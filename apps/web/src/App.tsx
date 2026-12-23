import { Component, type ReactNode, useEffect } from 'react';
import { AuthScreen } from './components/AuthScreen';
import { useRinging } from './components/auth/phoneSounds';
import { ScreenPicker } from './components/ScreenPicker';
import { Shell } from './components/Shell';
import { Logo, Toasts } from './components/ui';
import { desktop } from './lib/desktop';
import { GLOBAL_SHORTCUT_IDS, type ShortcutId, matchShortcut, normalizeSessionCode } from '@zirzircord/shared';
import { markSessionRead, runShortcut } from './lib/actions';
import { call, openModal, ui, useApp } from './lib/zz';

/**
 * Push-to-talk. In the window the key works everywhere, also while typing in the message box
 * (a key that types a character is kept out of the text while you're in a push-to-talk call).
 * The desktop apps add a global key, registered only while you're in such a call, so the key
 * isn't taken away from other apps the rest of the time.
 */
function usePushToTalk() {
  useEffect(() => {
    const inPttCall = () => call.state.pttMode && call.state.status !== 'idle';
    const isTyping = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      return t?.tagName === 'INPUT' || t?.tagName === 'TEXTAREA' || t?.isContentEditable;
    };
    const down = (e: KeyboardEvent) => {
      if (e.code !== ui.getState().pttKey || !inPttCall()) return;
      if (isTyping(e) && e.key.length === 1) e.preventDefault(); // don't type the key while talking
      if (!e.repeat) call.setPttPressed(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === ui.getState().pttKey) call.setPttPressed(false);
    };
    const blur = () => call.setPttPressed(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    const offDesktop = desktop?.onPtt((p) => call.setPttPressed(p));

    // Global key: only while in a push-to-talk call.
    let registered: string | null | undefined;
    const sync = () => {
      const want = inPttCall() ? ui.getState().pttKey : null;
      if (want === registered) return;
      registered = want;
      if (!desktop) return;
      Promise.resolve(desktop.setPttKey(want))
        .then((ok) => registered === want && ui.setState({ globalPtt: !want ? 'off' : ok === false ? 'failed' : 'ok' }))
        .catch(() => ui.setState({ globalPtt: 'failed' }));
    };
    sync();
    const unsubCall = call.store.subscribe((s, prev) => {
      if (s.pttMode !== prev.pttMode || (s.status === 'idle') !== (prev.status === 'idle')) sync();
    });
    const unsubUi = ui.subscribe((s, prev) => s.pttKey !== prev.pttKey && sync());
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
      offDesktop?.();
      unsubCall();
      unsubUi();
      if (registered) desktop?.setPttKey(null);
    };
  }, []);
}

/**
 * App shortcuts. Modifier combos only, so they also work while typing. The desktop app also
 * registers the call controls system-wide while you're in a call.
 */
function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      // Shift+Esc (fixed): mark every channel of this server as read.
      if (e.code === 'Escape' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !ui.getState().modal) return markSessionRead();
      const id = matchShortcut(ui.getState().shortcuts, e);
      if (!id) return;
      e.preventDefault();
      if (!ui.getState().globalShortcuts.includes(id)) runShortcut(id); // a global one reports itself
    };
    window.addEventListener('keydown', onKey);
    const offDesktop = desktop?.onShortcut?.((id) => runShortcut(id as ShortcutId));

    let registered = '[]';
    const sync = () => {
      const { shortcuts, recordingShortcut } = ui.getState();
      const want =
        call.state.status === 'idle' || recordingShortcut
          ? []
          : GLOBAL_SHORTCUT_IDS.flatMap((id) => (shortcuts[id] ? [{ ...shortcuts[id]!, id }] : []));
      const key = JSON.stringify(want);
      if (key === registered || !desktop?.setGlobalShortcuts) return;
      registered = key;
      desktop
        .setGlobalShortcuts(want)
        .then((refused) => {
          if (registered !== key) return;
          ui.setState({
            globalShortcuts: want.map((w) => w.id).filter((id) => !refused.includes(id)),
            // Keep the last warning while nothing is registered, so settings can still show it.
            ...(want.length && { refusedShortcuts: refused as ShortcutId[] }),
          });
        })
        .catch(() => ui.setState({ globalShortcuts: [] }));
    };
    sync();
    const unsubCall = call.store.subscribe((s, prev) => (s.status === 'idle') !== (prev.status === 'idle') && sync());
    const unsubUi = ui.subscribe((s, prev) => (s.shortcuts !== prev.shortcuts || s.recordingShortcut !== prev.recordingShortcut) && sync());
    return () => {
      window.removeEventListener('keydown', onKey);
      offDesktop?.();
      unsubCall();
      unsubUi();
      if (registered !== '[]') void desktop?.setGlobalShortcuts?.([]);
    };
  }, []);
}

/** Opens the join dialog for links like https://app/#join=ABCD-EFGH or zirzircord://join/ABCD-EFGH */
function useJoinLinks(signedIn: boolean) {
  useEffect(() => {
    if (!signedIn) return;
    const m = /join=([\w-]+)/.exec(location.hash);
    if (m && normalizeSessionCode(m[1])) {
      openModal({ type: 'joinSession', code: m[1] });
      history.replaceState(null, '', location.pathname);
    }
    return desktop?.onDeepLink((code) => openModal({ type: 'joinSession', code }));
  }, [signedIn]);
}

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="grid h-full place-items-center bg-rail p-6 text-center">
        <div className="max-w-md space-y-3">
          <h1 className="text-xl font-bold">Something went wrong</h1>
          <p className="text-sm text-muted">{this.state.error.message}</p>
          <button className="rounded-md bg-brand px-4 py-2 text-sm text-white" onClick={() => location.reload()}>
            Reload ZirZirCord
          </button>
        </div>
      </div>
    );
  }
}

export function App() {
  return (
    <ErrorBoundary>
      <AppInner />
    </ErrorBoundary>
  );
}

function AppInner() {
  const { ready, me, adding } = useApp((s) => ({ ready: s.ready, me: s.me, adding: s.addingAccount }));
  // After signing in, the sign-in phone rings for a moment before the app opens.
  const ringing = useRinging();
  usePushToTalk();
  useShortcuts();
  useJoinLinks(!!me);

  return (
    <>
      {!ready ? (
        <div className="grid h-full place-items-center bg-rail">
          <div className="flex flex-col items-center gap-4 text-muted">
            <div className="animate-pulse">
              <Logo size={72} />
            </div>
            Loading ZirZirCord…
          </div>
        </div>
      ) : me && !adding && !ringing ? (
        <Shell />
      ) : (
        <AuthScreen />
      )}
      <ScreenPicker />
      <Toasts />
    </>
  );
}
