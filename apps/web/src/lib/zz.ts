import { type AppState, CallManager, type CallState, type SoundEvent, ZirZirClient, linkVoiceState, webStorage } from '@zirzircord/client-core';
import { type Bindings, type ShortcutId, DEV_API_URL, PRODUCTION_API_URL, parseBindings } from '@zirzircord/shared';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { createStore } from 'zustand/vanilla';
import { desktop } from './desktop';
import { createRnnoiseProcessor } from './rnnoise';

function resolveApiUrl(): string {
  const fromEnv = import.meta.env.VITE_API_URL as string | undefined;
  if (fromEnv) return fromEnv;
  if (desktop?.apiUrl) return desktop.apiUrl;
  // Release builds (website, Tauri, Electron) never fall back to localhost.
  if (import.meta.env.PROD) return PRODUCTION_API_URL;
  if (desktop || location.protocol === 'file:' || !location.hostname) return DEV_API_URL;
  // Dev: the API runs next to the web dev server on port 4000.
  return `${location.protocol}//${location.hostname}:4000`;
}

/** Identifies this app to the server (X-ZZ-Client): website, Electron or Tauri build. */
const clientId = `${typeof window !== 'undefined' && window.__TAURI__ ? 'tauri' : desktop ? 'desktop' : 'web'}/${__APP_VERSION__}`;

export const zz = new ZirZirClient({ apiUrl: resolveApiUrl(), storage: webStorage, client: clientId });
export const call = new CallManager(
  zz.api,
  {
    noiseProcessor: createRnnoiseProcessor,
    onError: (m) => zz.notify(m, 'error'),
    onInfo: (m) => zz.notify(m, 'success'),
    onSound: (e) => soundHook(e),
  },
  webStorage,
);
/** Set by lib/sounds.ts (avoids a circular import at module load). */
export let soundHook: (e: SoundEvent) => void = () => {};
export function setSoundHook(fn: typeof soundHook) {
  soundHook = fn;
}
zz.onSound = (e) => soundHook(e);

linkVoiceState(zz, call);

zz.onSessionGone = (sid) => {
  if (call.state.sessionId === sid) call.leave();
};
zz.onChannelGone = (cid) => {
  if (call.state.channelId === cid) call.leave();
};

export function useApp<T>(sel: (s: AppState) => T): T {
  return useStore(zz.store, useShallow(sel));
}
export function useCall<T>(sel: (s: CallState) => T): T {
  return useStore(call.store, useShallow(sel));
}

// ------------------------------------------------------------------ UI state

export type Modal =
  | { type: 'createSession' }
  | { type: 'joinSession'; code?: string }
  | { type: 'createChannel'; channelType: 'TEXT' | 'VOICE' }
  | { type: 'editChannel'; channelId: string }
  | { type: 'sessionSettings'; tab?: string }
  | { type: 'userSettings'; tab?: string }
  | { type: 'nickname' }
  | { type: 'notifications'; sessionId: string }
  | { type: 'logout' }
  | { type: 'deleteAccount' }
  | { type: 'quickSwitcher' }
  | { type: 'shortcuts' }
  | null;

export interface UiState {
  modal: Modal;
  /** sessionId -> showing the call stage instead of chat */
  callView: Record<string, boolean>;
  membersOpen: boolean;
  drawerOpen: boolean;
  profile: { userId: string; sessionId: string; x: number; y: number } | null;
  lightbox: string | null;
  pttKey: string;
  /** Desktop global push-to-talk key: registered, refused by the system (e.g. Wayland), or not needed right now. */
  globalPtt: 'off' | 'ok' | 'failed';
  /** In-app keyboard shortcuts (see @zirzircord/shared shortcuts). */
  shortcuts: Bindings;
  /** Shortcuts currently registered system-wide (desktop, during a call), and those the system refused. */
  globalShortcuts: ShortcutId[];
  refusedShortcuts: ShortcutId[];
  /** A new combo is being captured in settings: global shortcuts are released meanwhile. */
  recordingShortcut: boolean;
  /** Screen share shown in the floating mini player (stays visible over chat). */
  miniScreen: { sessionId: string; identity: string } | null;
}

export const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);

export const ui = createStore<UiState>(() => ({
  modal: null,
  callView: {},
  // Remembered on wide screens; narrow ones always start closed (the list is an overlay there).
  membersOpen: (() => {
    if (typeof window === 'undefined') return true;
    if (window.innerWidth < 1024) return false;
    try {
      const saved = localStorage.getItem('zz.membersOpen');
      if (saved !== null) return saved === '1';
    } catch {}
    return window.innerWidth >= 1100;
  })(),
  drawerOpen: false,
  profile: null,
  lightbox: null,
  miniScreen: null,
  globalPtt: 'off',
  shortcuts: (() => {
    try {
      return parseBindings(localStorage.getItem('zz.shortcuts'), isMac);
    } catch {
      return parseBindings(null, isMac);
    }
  })(),
  globalShortcuts: [],
  refusedShortcuts: [],
  recordingShortcut: false,
  pttKey: (() => {
    try {
      return localStorage.getItem('zz.pttKey') ?? 'Backquote';
    } catch {
      return 'Backquote';
    }
  })(),
}));
export function useUi<T>(sel: (s: UiState) => T): T {
  return useStore(ui, useShallow(sel));
}
export const openModal = (modal: Modal) => ui.setState({ modal });
export const closeModal = () => ui.setState({ modal: null });

// Remember the member list choice on wide screens (narrow screens close it automatically).
ui.subscribe((s, prev) => {
  if (s.membersOpen === prev.membersOpen || typeof window === 'undefined' || window.innerWidth < 1024) return;
  try {
    localStorage.setItem('zz.membersOpen', s.membersOpen ? '1' : '0');
  } catch {}
});
