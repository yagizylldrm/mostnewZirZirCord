/** Bridge exposed by the desktop shell (undefined in the browser). Electron injects
 *  `window.zirzirDesktop` from its preload; the Tauri shell is adapted below. */
import type { Combo } from '@zirzircord/shared';

export interface ScreenSource {
  id: string;
  name: string;
  thumbnail: string;
  appIcon: string | null;
  isScreen: boolean;
}

export type UpdateStatus =
  | { state: 'upToDate' | 'busy' }
  // available: not installed yet. manual: the app can't update itself (Flatpak). installed: restart to finish.
  | { state: 'available' | 'manual' | 'installed'; version: string };

export interface DesktopUpdates {
  info(): Promise<{ version: string; autoUpdate: boolean }>;
  setAuto(enabled: boolean): Promise<void>;
  check(): Promise<UpdateStatus>;
  install(): Promise<UpdateStatus>;
  restart(): Promise<void>;
}

export interface DesktopBridge {
  platform: string;
  apiUrl?: string;
  onScreenPickerRequest(cb: (sources: ScreenSource[]) => void): () => void;
  chooseScreenSource(id: string | null, withAudio: boolean): void;
  /** Registers the global push-to-talk key (null releases it). Tauri resolves false when the system refuses it. */
  setPttKey(code: string | null): Promise<boolean> | void;
  onPtt(cb: (pressed: boolean) => void): () => void;
  /** Replaces the system-wide shortcuts; resolves the ids the system refused (Tauri only). */
  setGlobalShortcuts?(shortcuts: (Combo & { id: string })[]): Promise<string[]>;
  onShortcut?(cb: (id: string) => void): () => void;
  onDeepLink(cb: (code: string) => void): () => void;
  setBadge(count: number): void;
  /** App updates (Tauri). */
  updates?: DesktopUpdates;
  /** Native notifications (Tauri). Without it the web Notification API is used. */
  notifications?: {
    permission(): Promise<'granted' | 'denied' | 'default'>;
    request(): Promise<boolean>;
    show(title: string, body: string): void;
  };
}

/** Minimal shape of `window.__TAURI__` (enabled via `withGlobalTauri`). */
interface TauriGlobal {
  core: { invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown> };
  event: { listen<T>(name: string, cb: (e: { payload: T }) => void): Promise<() => void> };
}

declare global {
  interface Window {
    zirzirDesktop?: DesktopBridge;
    __TAURI__?: TauriGlobal;
  }
}

function tauriPlatform(): string {
  const ua = navigator.userAgent;
  if (/Mac/i.test(ua)) return 'darwin';
  if (/Windows/i.test(ua)) return 'win32';
  return 'linux';
}

function createTauriBridge(t: TauriGlobal): DesktopBridge {
  const on = <T>(name: string, cb: (payload: T) => void) => {
    const un = t.event.listen<T>(name, (e) => cb(e.payload));
    return () => void un.then((f) => f());
  };
  const call = (cmd: string, args?: Record<string, unknown>) => void t.core.invoke(cmd, args).catch(() => {});
  return {
    platform: tauriPlatform(),
    // Screen sharing has no native picker in the Tauri shell yet.
    onScreenPickerRequest: () => () => {},
    chooseScreenSource: () => {},
    setPttKey: (code) => t.core.invoke('set_ptt_key', { code }).then((ok) => ok !== false),
    onPtt: (cb) => on<boolean>('ptt', cb),
    setGlobalShortcuts: (shortcuts) => t.core.invoke('set_global_shortcuts', { shortcuts }) as Promise<string[]>,
    onShortcut: (cb) => on<string>('shortcut', cb),
    onDeepLink: (cb) => on<string>('deep-link', cb),
    setBadge: (count) => call('set_badge', { count: Math.max(0, Math.floor(count)) }),
    updates: {
      info: () => t.core.invoke('app_info') as Promise<{ version: string; autoUpdate: boolean }>,
      setAuto: async (enabled) => void (await t.core.invoke('set_auto_update', { enabled })),
      check: () => t.core.invoke('check_update') as Promise<UpdateStatus>,
      install: () => t.core.invoke('install_update') as Promise<UpdateStatus>,
      restart: async () => void (await t.core.invoke('restart_app')),
    },
    notifications: {
      permission: async () => {
        const granted = await t.core.invoke('plugin:notification|is_permission_granted').catch(() => null);
        return granted === true ? 'granted' : granted === false ? 'denied' : 'default';
      },
      request: async () => (await t.core.invoke('plugin:notification|request_permission').catch(() => 'denied')) === 'granted',
      show: (title, body) => call('plugin:notification|notify', { options: { title, body } }),
    },
  };
}

export const desktop: DesktopBridge | undefined =
  typeof window === 'undefined'
    ? undefined
    : (window.zirzirDesktop ?? (window.__TAURI__ ? createTauriBridge(window.__TAURI__) : undefined));
