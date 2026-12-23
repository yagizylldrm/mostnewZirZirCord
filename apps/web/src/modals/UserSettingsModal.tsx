import { type Combo, GLOBAL_SHORTCUT_IDS, PROFILE_IMAGE_MAX_BYTES, SHORTCUTS, SHORTCUT_IDS, STATUSES, type ShortcutId, type UserStatus, comboFromEvent, defaultBindings, findConflict, formatCombo, nameProblem } from '@zirzircord/shared';
import { Copy } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { SOUND_GROUPS, type SoundGroup } from '@zirzircord/client-core';
import { Play } from 'lucide-react';
import { useStore } from 'zustand';
import { ImageCropper } from '../components/ImageCropper';
import { BotSettings } from './BotSettings';
import { UpdateSettings } from './UpdateSettings';
import { Avatar, Banner, Button, Field, Modal, Toggle, ToggleRow, cx, inputCls } from '../components/ui';
import { sounds } from '../lib/sounds';
import { copyText } from '../lib/format';
import { desktop } from '../lib/desktop';
import { call, closeModal, isMac, openModal, ui, useApp, useCall, useUi, zz } from '../lib/zz';

type Tab = 'profile' | 'account' | 'voice' | 'keybinds' | 'sounds' | 'bots' | 'updates';

const TABS: Tab[] = ['profile', 'account', 'voice', 'keybinds', 'sounds', 'bots', 'updates'];

export function UserSettingsModal({ initialTab }: { initialTab?: string }) {
  const [tab, setTab] = useState<Tab>(TABS.includes(initialTab as Tab) ? (initialTab as Tab) : 'profile');
  return (
    <Modal title="User settings" onClose={closeModal} wide>
      <div className="flex flex-col gap-4 md:flex-row">
        <nav className="flex shrink-0 gap-1 md:w-40 md:flex-col">
          {(
            [
              ['profile', 'Profile'],
              ['account', 'Account'],
              ['voice', 'Voice & video'],
              ['keybinds', 'Keybinds'],
              ['bots', 'Bots'],
              ['sounds', 'Sounds'],
              ...(desktop?.updates ? [['updates', 'Updates']] : []),
            ] as [Tab, string][]
          ).map(([t, l]) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={cx('rounded-md px-3 py-2 text-left text-sm whitespace-nowrap', tab === t ? 'bg-field text-fg' : 'text-muted hover:bg-hover')}
            >
              {l}
            </button>
          ))}
        </nav>
        <div className="min-w-0 flex-1">
          {tab === 'profile' && <Profile />}
          {tab === 'account' && <Account />}
          {tab === 'voice' && <VoiceSettings />}
          {tab === 'keybinds' && <KeybindSettings />}
          {tab === 'bots' && <BotSettings />}
          {tab === 'sounds' && <SoundSettings />}
          {tab === 'updates' && desktop?.updates && <UpdateSettings updates={desktop.updates} />}
        </div>
      </div>
    </Modal>
  );
}

function Profile() {
  const me = useApp((s) => s.me!);
  const [name, setName] = useState(me.displayName);
  const [bio, setBio] = useState(me.bio);
  const [color, setColor] = useState(me.bannerColor);
  const [status, setStatus] = useState<UserStatus>(me.status);
  const fileRef = useRef<HTMLInputElement>(null);
  const bannerRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<'avatar' | 'banner' | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    // A new name follows the naming rules; an older, shorter one can stay.
    const problem = name.trim() !== me.displayName ? nameProblem(name) : null;
    if (problem) return zz.notify(problem, 'error');
    if (await zz.attempt(() => zz.updateProfile({ displayName: name.trim(), bio, bannerColor: color, status }))) zz.notify('Profile saved', 'success');
  };
  const [cropping, setCropping] = useState<{ kind: 'avatar' | 'banner'; file: File } | null>(null);
  /** Pictures open the cropper; animated GIFs go up as they are (a canvas would keep only one frame). */
  const pick = (kind: 'avatar' | 'banner', f: File | undefined) => {
    if (!f) return;
    if (f.size > PROFILE_IMAGE_MAX_BYTES) return zz.notify('Images can be at most 10 MB', 'error');
    if (f.type === 'image/gif') void upload(kind, f);
    else setCropping({ kind, file: f });
  };
  const upload = async (kind: 'avatar' | 'banner', f: Blob) => {
    setBusy(kind);
    const ok = await zz.attempt(() => (kind === 'avatar' ? zz.uploadAvatar(f, f.type) : zz.uploadBanner(f, f.type)));
    setBusy(null);
    if (ok) zz.notify(kind === 'avatar' ? 'Avatar updated' : 'Banner updated', 'success');
  };
  const accept = 'image/png,image/jpeg,image/webp,image/gif';
  return (
    <form onSubmit={save} className="space-y-4">
      <div className="overflow-hidden rounded-xl bg-side">
        <div className="group relative">
          <Banner user={{ ...me, bannerColor: color }} height={110} animate />
          <div className="absolute top-2 right-2 flex gap-1.5">
            <Button type="button" variant="secondary" className="bg-black/60 px-2.5 py-1 text-xs" onClick={() => bannerRef.current?.click()} disabled={busy === 'banner'}>
              {busy === 'banner' ? 'Uploading…' : me.bannerUrl ? 'Change banner' : 'Upload banner'}
            </Button>
            {me.bannerUrl && (
              <Button type="button" variant="secondary" className="bg-black/60 px-2.5 py-1 text-xs" onClick={() => zz.attempt(() => zz.updateProfile({ bannerUploadId: null }))}>
                Remove
              </Button>
            )}
          </div>
        </div>
        <div className="flex items-end gap-3 px-4 pb-3">
          <button type="button" className="-mt-8 rounded-full border-4 border-side" onClick={() => fileRef.current?.click()} title="Change avatar">
            <Avatar name={name || me.displayName} url={me.avatarUrl} staticUrl={me.avatarStaticUrl} size={72} animate />
          </button>
          <div className="pb-1">
            <div className="font-semibold">{name}</div>
            <button
              type="button"
              className="flex items-center gap-1 font-mono text-xs text-muted hover:text-fg"
              onClick={async () => (await copyText(me.publicId)) && zz.notify('ID copied', 'success')}
            >
              {me.publicId} <Copy size={11} />
            </button>
          </div>
          <div className="ml-auto flex gap-2 pb-1">
            <Button type="button" variant="secondary" className="px-3 py-1.5 text-xs" onClick={() => fileRef.current?.click()} disabled={busy === 'avatar'}>
              {busy === 'avatar' ? 'Uploading…' : 'Change avatar'}
            </Button>
            {me.avatarUrl && (
              <Button type="button" variant="ghost" className="px-3 py-1.5 text-xs" onClick={() => zz.attempt(() => zz.updateProfile({ avatarUploadId: null }))}>
                Remove
              </Button>
            )}
          </div>
        </div>
        <p className="px-4 pb-3 text-xs text-faint">
          PNG, JPG, WebP or <b>GIF</b> (up to 10 MB). Animated avatars move when you talk in voice, when someone hovers them, and on your profile card.
        </p>
        <input ref={fileRef} type="file" accept={accept} hidden onChange={(e) => (pick('avatar', e.target.files?.[0]), (e.target.value = ''))} />
        {cropping && (
          <ImageCropper
            file={cropping.file}
            kind={cropping.kind}
            onCancel={() => setCropping(null)}
            onDone={(blob) => (setCropping(null), void upload(cropping.kind, blob))}
          />
        )}
        <input ref={bannerRef} type="file" accept={accept} hidden onChange={(e) => (pick('banner', e.target.files?.[0]), (e.target.value = ''))} />
      </div>
      <Field label="Display name" hint="At least 6 characters, no spaces.">
        <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={32} required />
      </Field>
      <Field label="About me">
        <textarea className={`${inputCls} resize-none`} rows={3} value={bio} onChange={(e) => setBio(e.target.value)} maxLength={300} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Banner color (when no image)">
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="h-10 w-full cursor-pointer rounded-md bg-rail" />
        </Field>
        <Field label="Status">
          <select className={inputCls} value={status} onChange={(e) => setStatus(e.target.value as UserStatus)}>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {{ ONLINE: 'Online', IDLE: 'Idle', DND: 'Do not disturb', INVISIBLE: 'Invisible' }[s]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Button>Save profile</Button>
    </form>
  );
}

function Account() {
  const me = useApp((s) => s.me!);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const upgrade = async (e: FormEvent) => {
    e.preventDefault();
    if ((await zz.attempt(() => zz.upgrade(email, password))) !== undefined) zz.notify('Account created — your ID stays the same', 'success');
  };
  return (
    <div className="space-y-5">
      {me.isGuest ? (
        <form onSubmit={upgrade} className="space-y-3 rounded-lg bg-side p-4">
          <div>
            <div className="font-semibold">You are a guest</div>
            <p className="text-sm text-muted">
              Guest identities live on this device only. Create an account to keep <span className="font-mono">{me.publicId}</span>, sign in elsewhere and own set sessions.
            </p>
          </div>
          <Field label="Email">
            <input className={inputCls} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Field label="Password">
            <input className={inputCls} type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Button>Create account</Button>
        </form>
      ) : (
        <>
          <div className="rounded-lg bg-side p-4 text-sm">
            <div className="text-xs font-bold text-muted">EMAIL (PRIVATE)</div>
            {me.email}
          </div>
          <ChangePassword />
          <div className="space-y-2 rounded-lg bg-side p-4">
            <div className="font-semibold">Other devices</div>
            <p className="text-sm text-muted">Signs this account out everywhere else (other browsers, the desktop and phone apps). You stay signed in here.</p>
            <Button
              variant="secondary"
              onClick={async () =>
                confirm('Sign out every other device?') && (await zz.attempt(() => zz.logoutOthers())) !== undefined && zz.notify('Signed out of other devices', 'success')
              }
            >
              Sign out other devices
            </Button>
          </div>
        </>
      )}
      <Button variant="secondary" onClick={() => openModal({ type: 'logout' })}>
        Log out
      </Button>
      <div className="rounded-lg border border-danger/40 p-4">
        <div className="font-semibold text-danger">Delete account</div>
        <p className="mt-1 mb-3 text-sm text-muted">
          Permanently deletes your profile, avatar, banner and stickers. Messages stay as “Deleted user”; sessions you own pass to the member who
          joined first.
          {me.isGuest && ' Guest accounts are also deleted automatically after 24 hours offline.'}
        </p>
        <Button variant="danger" onClick={() => openModal({ type: 'deleteAccount' })}>
          Delete account…
        </Button>
      </div>
    </div>
  );
}

function ChangePassword() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const ok = await zz.attempt(() => zz.changePassword(current, next));
    setBusy(false);
    if (ok !== undefined) {
      setCurrent('');
      setNext('');
      zz.notify('Password changed. Other devices were signed out.', 'success');
    }
  };
  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg bg-side p-4">
      <div className="font-semibold">Change password</div>
      <Field label="Current password">
        <input className={inputCls} type="password" required autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
      </Field>
      <Field label="New password" hint="At least 8 characters. Every other device will be signed out.">
        <input className={inputCls} type="password" required minLength={8} autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
      </Field>
      <Button disabled={busy}>{busy ? 'Saving…' : 'Change password'}</Button>
    </form>
  );
}

function VoiceSettings() {
  const c = useCall((c) => ({
    ptt: c.pttMode,
    ns: c.noiseSuppression,
    input: c.inputDeviceId,
    output: c.outputDeviceId,
  }));
  const pttKey = useUi((u) => u.pttKey);
  const globalPtt = useUi((u) => u.globalPtt);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [binding, setBinding] = useState(false);
  const [level, setLevel] = useState(0);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    navigator.mediaDevices?.enumerateDevices().then(setDevices).catch(() => {});
  }, []);

  useEffect(() => {
    if (!binding) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      ui.setState({ pttKey: e.code });
      try {
        localStorage.setItem('zz.pttKey', e.code);
      } catch {}
      setBinding(false);
    };
    window.addEventListener('keydown', onKey, { once: true });
    return () => window.removeEventListener('keydown', onKey);
  }, [binding]);

  // Mic test meter
  useEffect(() => {
    if (!testing) return;
    let stop = false;
    let stream: MediaStream | undefined;
    let ctx: AudioContext | undefined;
    (async () => {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: c.input ?? undefined, noiseSuppression: c.ns === 'browser' } });
      setDevices(await navigator.mediaDevices.enumerateDevices());
      ctx = new AudioContext();
      const an = ctx.createAnalyser();
      ctx.createMediaStreamSource(stream).connect(an);
      const buf = new Uint8Array(an.fftSize);
      const tick = () => {
        if (stop) return;
        an.getByteTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
        setLevel(Math.min(1, peak / 90));
        requestAnimationFrame(tick);
      };
      tick();
    })().catch(() => zz.notify('Microphone permission denied', 'error'));
    return () => {
      stop = true;
      stream?.getTracks().forEach((t) => t.stop());
      ctx?.close();
    };
  }, [testing, c.input, c.ns]);

  const inputs = devices.filter((d) => d.kind === 'audioinput');
  const outputs = devices.filter((d) => d.kind === 'audiooutput');

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Input device">
          <select className={inputCls} value={c.input ?? 'default'} onChange={(e) => call.setDevice('audioinput', e.target.value)}>
            {inputs.length === 0 && <option value="default">Default</option>}
            {inputs.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || 'Microphone'}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Output device">
          <select className={inputCls} value={c.output ?? 'default'} onChange={(e) => call.setDevice('audiooutput', e.target.value)} disabled={outputs.length === 0}>
            {outputs.length === 0 && <option value="default">System default</option>}
            {outputs.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || 'Speaker'}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="space-y-2">
        <Button variant="secondary" onClick={() => setTesting((t) => !t)}>
          {testing ? 'Stop mic test' : "Let's check — mic test"}
        </Button>
        {testing && (
          <div className="h-2 overflow-hidden rounded bg-line">
            <div className={cx('h-full transition-all duration-75', level > 0.8 ? 'bg-danger' : 'bg-ok')} style={{ width: `${level * 100}%` }} />
          </div>
        )}
      </div>
      <Field label="Noise suppression" hint="RNNoise is an AI filter that removes keyboard, fan and background noise. Uses a bit more CPU.">
        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              ['rnnoise', 'AI (RNNoise)'],
              ['browser', 'Standard'],
              ['off', 'Off'],
            ] as const
          ).map(([v, l]) => (
            <button
              key={v}
              onClick={() => call.setNoiseSuppression(v)}
              className={cx('rounded-md border px-2 py-2 text-sm', c.ns === v ? 'border-brand bg-brand/10' : 'border-line')}
            >
              {l}
            </button>
          ))}
        </div>
      </Field>
      <div className="divide-y divide-line">
        <ToggleRow
          title="Push to talk"
          desc={
            desktop
              ? 'Works everywhere while you are in a call, even when ZirZirCord is in the background.'
              : 'Works while this tab is in front, also while typing. Browsers don’t let a page hear keys pressed in other apps: use the desktop app for that.'
          }
          checked={c.ptt}
          onChange={(v) => call.setPttMode(v)}
        />
      </div>
      {c.ptt && (
        <Field label="Push-to-talk key">
          <Button variant="secondary" onClick={() => setBinding(true)} className="font-mono">
            {binding ? 'Press any key…' : pttKey}
          </Button>
          {TYPING_KEY.test(pttKey) && (
            <p className="mt-1.5 text-xs text-muted">
              While you’re in a call this key won’t type in the message box. Pick a key like F8 or Caps Lock to keep typing it.
            </p>
          )}
          {globalPtt === 'failed' && (
            <p className="mt-1.5 text-xs text-warn">
              Your system refused this key as a global shortcut (Linux Wayland doesn’t allow them, or another app uses the key). It still works while ZirZirCord
              is in front.
            </p>
          )}
          {window.zirzirDesktop && desktop?.platform === 'darwin' && (
            <p className="mt-1.5 text-xs text-muted">
              macOS: allow ZirZirCord under System Settings → Privacy &amp; Security → Accessibility and Input Monitoring, then restart the app.
            </p>
          )}
        </Field>
      )}
    </div>
  );
}

/** Keys that type a character (they're kept out of the message box while talking). */
const TYPING_KEY = /^(Key[A-Z]|Digit\d|Numpad\d|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Space|IntlBackslash)$/;

function KeybindSettings() {
  const bindings = useUi((u) => u.shortcuts);
  const refused = useUi((u) => u.refusedShortcuts);
  const [editing, setEditing] = useState<ShortcutId | null>(null);
  const hasGlobal = !!desktop?.setGlobalShortcuts;
  const [hint, setHint] = useState('');

  const save = (next: typeof bindings) => {
    ui.setState({ shortcuts: next });
    try {
      localStorage.setItem('zz.shortcuts', JSON.stringify(next));
    } catch {}
  };

  useEffect(() => {
    if (!editing) return;
    ui.setState({ recordingShortcut: true }); // otherwise a global shortcut swallows the keys
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation(); // Esc cancels here instead of closing the whole dialog
      if (e.code === 'Escape') return (setEditing(null), setHint(''));
      const combo = comboFromEvent(e);
      if (!combo) return setHint('Hold Ctrl, Alt or Cmd and press a key.');
      const clash = findConflict(bindings, combo, editing);
      if (clash) return setHint(`${formatCombo(combo, isMac)} is already used for "${SHORTCUTS[clash].label}".`);
      save({ ...bindings, [editing]: combo as Combo });
      setEditing(null);
      setHint('');
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      ui.setState({ recordingShortcut: false });
    };
  }, [editing, bindings]);

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">These work anywhere in the app, even while you type.{' '}
        {hasGlobal
          ? 'The ones marked “global” also work while another app is in front, as long as you’re in a call.'
          : 'They only work while ZirZirCord is in front.'}{' '}
        Shift+Esc marks the whole server as read. Push-to-talk is set under Voice &amp; video.
      </p>
      <div className="divide-y divide-line">
        {SHORTCUT_IDS.map((id) => (
          <div key={id} className="flex items-center justify-between gap-3 py-2.5">
            <span className="text-sm">
              {SHORTCUTS[id].label}
              {hasGlobal && GLOBAL_SHORTCUT_IDS.includes(id) && <span className="ml-2 rounded bg-brand/15 px-1.5 text-[10px] font-bold text-brand">global</span>}
              {refused.includes(id) && bindings[id] && (
                <span className="block text-xs text-warn">Your system refused this as a global shortcut. It works while ZirZirCord is in front.</span>
              )}
            </span>
            <div className="flex items-center gap-2">
              <Button variant="secondary" className="min-w-28 font-mono text-xs" onClick={() => (setEditing(editing === id ? null : id), setHint(''))}>
                {editing === id ? 'Press keys…' : bindings[id] ? formatCombo(bindings[id]!, isMac) : 'Not set'}
              </Button>
              {bindings[id] && editing !== id && (
                <Button variant="ghost" className="px-2 py-1.5 text-xs" onClick={() => save({ ...bindings, [id]: null })}>
                  Clear
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>
      {hint && <p className="text-xs text-warn">{hint}</p>}
      <Button variant="ghost" className="px-3 py-1.5 text-xs" onClick={() => (save(defaultBindings(isMac)), setEditing(null), setHint(''))}>
        Reset to defaults
      </Button>
    </div>
  );
}

function SoundSettings() {
  const prefs = useStore(sounds.store);
  return (
    <div className="space-y-4">
      <ToggleRow title="Sound effects" desc="Join/leave chimes, message sounds and pings." checked={prefs.enabled} onChange={(v) => sounds.update({ enabled: v })} />
      <Field label={`Volume · ${Math.round(prefs.volume * 100)}%`}>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={prefs.volume}
          disabled={!prefs.enabled}
          onChange={(e) => sounds.update({ volume: Number(e.target.value) })}
          onPointerUp={() => sounds.preview('message')}
          className="w-full accent-brand disabled:opacity-40"
        />
      </Field>
      <div className={cx('divide-y divide-line rounded-lg bg-side px-3', !prefs.enabled && 'pointer-events-none opacity-40')}>
        {(Object.keys(SOUND_GROUPS) as SoundGroup[]).map((g) => (
          <div key={g} className="flex items-center gap-3 py-2.5">
            <button
              type="button"
              onClick={() => sounds.preview(SOUND_GROUPS[g].preview)}
              className="grid size-8 shrink-0 place-items-center rounded-full bg-field text-muted hover:text-fg"
              aria-label={`Preview: ${SOUND_GROUPS[g].label}`}
              title="Preview"
            >
              <Play size={14} />
            </button>
            <span className="flex-1 text-sm">{SOUND_GROUPS[g].label}</span>
            <Toggle checked={prefs.groups[g]} onChange={(v) => sounds.update({ groups: { [g]: v } })} />
          </div>
        ))}
      </div>
      <p className="text-xs text-faint">
        Message sounds follow each session's notification settings (a muted session or channel stays silent). Do Not Disturb silences message
        and ping sounds. Settings are saved on this device.
      </p>
    </div>
  );
}
