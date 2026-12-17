import type { RoleDTO } from '@zirzircord/shared';
import { describe, expect, it } from 'vitest';
import { type SessionView, memberGroups } from '../store';

type M = { id: string; role?: 'OWNER' | 'MOD' | 'MEMBER'; roleIds?: string[]; deleted?: boolean };
const member = ({ id, role = 'MEMBER', roleIds = [], deleted = false }: M) => ({
  user: { id, displayName: id, isDeleted: deleted },
  role,
  nickname: null,
  roleIds,
});
const role = (id: string, name: string, position: number, color: string | null = null): RoleDTO => ({ id, name, color, position, permissions: [] });

function view(members: M[], present: string[], roles: RoleDTO[] = []): SessionView {
  return {
    members: Object.fromEntries(members.map((m) => [m.id, member(m)])),
    roles,
    presence: { present: present.map((userId, i) => ({ userId, since: i })) },
  } as unknown as SessionView;
}
const shape = (v: SessionView) => memberGroups(v).map((g) => [g.title, g.members.map((m) => m.user.id)]);

describe('memberGroups', () => {
  it('orders: Owner, Moderators, custom roles by position (high to low), Members, then Away', () => {
    const roles = [role('r-low', 'Helpers', 1), role('r-high', 'Staff', 5, '#ff0000')];
    const v = view(
      [
        { id: 'owner', role: 'OWNER' },
        { id: 'mod', role: 'MOD' },
        { id: 'helper', roleIds: ['r-low'] },
        { id: 'staff', roleIds: ['r-high'] },
        { id: 'plain' },
        { id: 'gone' },
      ],
      ['plain', 'helper', 'staff', 'mod', 'owner'],
      roles,
    );
    expect(shape(v)).toEqual([
      ['Owner', ['owner']],
      ['Moderators', ['mod']],
      ['Staff', ['staff']],
      ['Helpers', ['helper']],
      ['Members', ['plain']],
      ['Away', ['gone']],
    ]);
    expect(memberGroups(v).find((g) => g.title === 'Staff')?.color).toBe('#ff0000');
    expect(memberGroups(v).find((g) => g.title === 'Away')?.present).toBe(false);
  });

  it('a member with several roles is listed under the highest one only', () => {
    const roles = [role('a', 'Low', 1), role('b', 'High', 9)];
    const g = memberGroups(view([{ id: 'x', roleIds: ['a', 'b'] }], ['x'], roles));
    expect(g.map((x) => x.title)).toEqual(['High']);
  });

  it('calls the plain group "Here now" while the session has no custom roles', () => {
    expect(shape(view([{ id: 'a' }, { id: 'b' }], ['a', 'b']))).toEqual([['Here now', ['a', 'b']]]);
  });

  it('keeps the presence order (longest here first) inside a group', () => {
    const v = view([{ id: 'a' }, { id: 'b' }, { id: 'c' }], ['c', 'a', 'b']);
    expect(shape(v)).toEqual([['Here now', ['c', 'a', 'b']]]);
  });

  it('omits empty groups and the Away group when everyone is here', () => {
    const roles = [role('r', 'Staff', 3)];
    expect(shape(view([{ id: 'a' }], ['a'], roles))).toEqual([['Members', ['a']]]);
  });

  it('leaves out deleted accounts, even if they still have a presence entry', () => {
    const v = view([{ id: 'a' }, { id: 'old', deleted: true }], ['a', 'old']);
    expect(shape(v)).toEqual([['Here now', ['a']]]);
    expect(memberGroups(view([{ id: 'old', deleted: true }], [])).length).toBe(0);
  });

  it('puts everyone under Away when nobody is present', () => {
    expect(shape(view([{ id: 'a' }, { id: 'b', role: 'OWNER' }], []))).toEqual([['Away', ['a', 'b']]]);
  });

  it('survives a view without a roles list (older snapshot), also with people present', () => {
    const v = view([{ id: 'a' }, { id: 'b', role: 'OWNER' }, { id: 'c' }], ['a', 'b']);
    (v as { roles?: RoleDTO[] }).roles = undefined;
    expect(shape(v)).toEqual([
      ['Owner', ['b']],
      ['Here now', ['a']],
      ['Away', ['c']],
    ]);
  });

  it('ignores role ids that no longer exist', () => {
    expect(shape(view([{ id: 'a', roleIds: ['deleted-role'] }], ['a'], [role('r', 'Staff', 1)]))).toEqual([['Members', ['a']]]);
  });
});
