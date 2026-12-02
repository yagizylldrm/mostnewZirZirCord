import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';

export type SessionTab = 'chat' | 'voice' | 'members';

/** Small shared UI state: which session tab is showing, and requests to switch to one (bubble, notifications). */
export const nav = createStore<{ visibleTab: SessionTab | null; wantTab: SessionTab | null }>(() => ({ visibleTab: null, wantTab: null }));
export const useNav = <T,>(sel: (s: { visibleTab: SessionTab | null; wantTab: SessionTab | null }) => T) => useStore(nav, sel);

/** Opens a session on a given tab. */
export function goToTab(tab: SessionTab) {
  nav.setState({ wantTab: tab });
}
