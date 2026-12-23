import { describe, expect, it } from 'vitest';
import { GLOBAL_SHORTCUT_IDS, defaultBindings, matchShortcut, parseBindings } from './shortcuts';

const press = (code: string, mods: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>>) => ({
  code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

describe('keybinds', () => {
  it('has Discord-like navigation defaults', () => {
    const b = defaultBindings();
    expect(matchShortcut(b, press('ArrowUp', { altKey: true }))).toBe('prevChannel');
    expect(matchShortcut(b, press('ArrowDown', { altKey: true }))).toBe('nextChannel');
    expect(matchShortcut(b, press('ArrowUp', { altKey: true, shiftKey: true }))).toBe('prevUnread');
    expect(matchShortcut(b, press('ArrowDown', { altKey: true, shiftKey: true }))).toBe('nextUnread');
    expect(matchShortcut(b, press('KeyX', { altKey: true }))).toBe('leaveCall');
  });

  it('uses Cmd on a Mac and Ctrl elsewhere for the quick switcher and the help list', () => {
    expect(matchShortcut(defaultBindings(true), press('KeyK', { metaKey: true }))).toBe('quickSwitcher');
    expect(matchShortcut(defaultBindings(false), press('KeyK', { ctrlKey: true }))).toBe('quickSwitcher');
    expect(matchShortcut(parseBindings(null, true), press('Slash', { metaKey: true }))).toBe('shortcutsHelp');
  });

  it('leaves a new default unbound when the user already uses that combo for something else', () => {
    const b = parseBindings(JSON.stringify({ toggleMembers: { code: 'KeyX', alt: true } }));
    expect(b.leaveCall).toBeNull();
    expect(matchShortcut(b, press('KeyX', { altKey: true }))).toBe('toggleMembers');
  });

  it('makes only the call controls global', () => {
    expect(GLOBAL_SHORTCUT_IDS).toEqual(['toggleMic', 'toggleDeafen', 'toggleCamera', 'leaveCall']);
  });
});
