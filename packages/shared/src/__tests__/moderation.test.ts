import { describe, expect, it } from 'vitest';
import { type Actor, canDeleteMessage, canLiftBan } from '..';

const roles = [
  { id: 'high', permissions: ['message.deleteAny', 'session.ban'], position: 2 },
  { id: 'low', permissions: ['message.deleteAny', 'session.ban'], position: 1 },
];
const withRole = (id: string): Actor => ({ role: 'MEMBER', roleIds: [id], roles });

describe('canDeleteMessage', () => {
  it('own messages always, others only with deleteAny and a higher rank', () => {
    expect(canDeleteMessage('MEMBER', 'me', 'me', 'MEMBER')).toBe(true);
    expect(canDeleteMessage('MOD', 'me', 'me', 'MOD')).toBe(true);
    expect(canDeleteMessage('MEMBER', 'me', 'x', 'MEMBER')).toBe(false);
    expect(canDeleteMessage('MOD', 'me', 'x', 'MEMBER')).toBe(true);
    expect(canDeleteMessage('MOD', 'me', 'x', 'MOD')).toBe(false);
    expect(canDeleteMessage('MOD', 'me', 'x', 'OWNER')).toBe(false);
    expect(canDeleteMessage('OWNER', 'me', 'x', 'MOD')).toBe(true);
  });

  it('authors who left or were deleted have no rank to outrank', () => {
    expect(canDeleteMessage('MOD', 'me', 'x', null)).toBe(true);
    expect(canDeleteMessage('MOD', 'me', null, null)).toBe(true);
    expect(canDeleteMessage('MEMBER', 'me', null, null)).toBe(false);
    expect(canDeleteMessage(null, 'me', 'me', null)).toBe(true); // own message: always (channel access is checked first)
  });

  it('custom roles follow their position', () => {
    expect(canDeleteMessage(withRole('high'), 'me', 'x', withRole('low'))).toBe(true);
    expect(canDeleteMessage(withRole('low'), 'me', 'x', withRole('high'))).toBe(false);
    expect(canDeleteMessage(withRole('low'), 'me', 'x', withRole('low'))).toBe(false);
    expect(canDeleteMessage(withRole('high'), 'me', 'x', 'MOD')).toBe(false);
    expect(canDeleteMessage(withRole('low'), 'me', 'x', 'MEMBER')).toBe(true);
  });
});

describe('canLiftBan', () => {
  it('own bans and bans by people below you, never the owner’s or a peer’s', () => {
    expect(canLiftBan('MOD', 'me', 'me', 'MOD')).toBe(true);
    expect(canLiftBan('OWNER', 'me', 'x', 'MOD')).toBe(true);
    expect(canLiftBan('MOD', 'me', 'x', 'OWNER')).toBe(false);
    expect(canLiftBan('MOD', 'me', 'x', 'MOD')).toBe(false);
    expect(canLiftBan('MOD', 'me', 'x', withRole('high'))).toBe(true);
    expect(canLiftBan(withRole('low'), 'me', 'x', withRole('high'))).toBe(false);
  });

  it('bans by people who are no longer members can be lifted', () => {
    expect(canLiftBan('MOD', 'me', 'gone', null)).toBe(true);
  });
});
