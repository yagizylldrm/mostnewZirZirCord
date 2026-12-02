import { ROLE_PERMISSIONS, type RoleDTO, type SessionAction } from '@zirzircord/shared';
import type { SessionView } from '@zirzircord/client-core';
import { useEffect, useState } from 'react';
import { Alert, Pressable, Text, TextInput, View } from 'react-native';
import { Btn, Sheet, ToggleRow } from '../components/ui';
import { C, s } from '../theme';
import { zz } from '../zz';

const SWATCHES = ['#e74c3c', '#e67e22', '#f1c40f', '#2ecc71', '#1abc9c', '#3498db', '#9b59b6', '#e91e63', '#95a5a6'];

/** Owner-only role list in the session settings: create, order, edit, delete. */
export function RolesSection({ view }: { view: SessionView }) {
  const roles = view.roles ?? [];
  const [editing, setEditing] = useState<string | null>(null);
  const role = roles.find((r) => r.id === editing) ?? null;
  const move = (i: number, delta: number) => {
    const ids = roles.map((r) => r.id);
    const j = i + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    void zz.attempt(() => zz.api.orderRoles(view.session.id, ids));
  };
  return (
    <>
      <Text style={s.label}>Roles</Text>
      <Text style={s.muted}>Higher roles outrank lower ones. Give roles from a member’s profile.</Text>
      {roles.map((r, i) => (
        <View key={r.id} style={[s.row, s.card, { gap: 8 }]}>
          <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: r.color ?? 'transparent', borderWidth: 1, borderColor: C.line }} />
          <Pressable style={s.flex} onPress={() => setEditing(r.id)}>
            <Text style={[s.text, { color: r.color ?? C.fg, fontWeight: '600' }]}>{r.name}</Text>
          </Pressable>
          <Pressable hitSlop={8} disabled={i === 0} onPress={() => move(i, -1)} accessibilityLabel={`Move ${r.name} up`}>
            <Text style={{ color: i === 0 ? C.faint : C.muted, fontSize: 18 }}>↑</Text>
          </Pressable>
          <Pressable hitSlop={8} disabled={i === roles.length - 1} onPress={() => move(i, 1)} accessibilityLabel={`Move ${r.name} down`}>
            <Text style={{ color: i === roles.length - 1 ? C.faint : C.muted, fontSize: 18 }}>↓</Text>
          </Pressable>
        </View>
      ))}
      <Btn
        variant="secondary"
        title="＋ Create role"
        onPress={() => zz.attempt(() => zz.api.createRole(view.session.id, { name: 'New role', color: null, permissions: [] })).then((r) => r && setEditing(r.role.id))}
      />
      <Sheet visible={!!role} title={role?.name ?? ''} onClose={() => setEditing(null)}>
        {role && <RoleEditor key={role.id} role={role} onDone={() => setEditing(null)} />}
      </Sheet>
    </>
  );
}

function RoleEditor({ role, onDone }: { role: RoleDTO; onDone: () => void }) {
  const [name, setName] = useState(role.name);
  const [color, setColor] = useState<string | null>(role.color);
  const [perms, setPerms] = useState<SessionAction[]>(role.permissions);
  useEffect(() => {
    setName(role.name);
    setColor(role.color);
    setPerms(role.permissions);
  }, [role.name, role.color, role.permissions]);
  const save = async () => {
    if (await zz.attempt(() => zz.api.updateRole(role.id, { name: name.trim(), color, permissions: perms }))) {
      zz.notify('Role saved', 'success');
      onDone();
    }
  };
  return (
    <>
      <Text style={s.label}>Name</Text>
      <TextInput style={s.input} value={name} onChangeText={setName} maxLength={32} placeholderTextColor={C.faint} />
      <Text style={s.label}>Colour</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        <Pressable onPress={() => setColor(null)} style={{ height: 32, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: color === null ? C.brand : C.line, justifyContent: 'center' }}>
          <Text style={s.muted}>None</Text>
        </Pressable>
        {SWATCHES.map((c) => (
          <Pressable
            key={c}
            onPress={() => setColor(c)}
            accessibilityLabel={`Colour ${c}`}
            style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: c, borderWidth: 3, borderColor: color === c ? 'white' : 'transparent' }}
          />
        ))}
      </View>
      <Text style={s.label}>Permissions</Text>
      <View style={s.card}>
        {ROLE_PERMISSIONS.map((p) => (
          <ToggleRow
            key={p.action}
            title={p.label}
            value={perms.includes(p.action)}
            onChange={(on) => setPerms((cur) => (on ? [...cur, p.action] : cur.filter((x) => x !== p.action)))}
          />
        ))}
      </View>
      <Btn title="Save" disabled={!name.trim()} onPress={save} />
      <Btn
        variant="danger"
        title="Delete role"
        onPress={() =>
          Alert.alert(`Delete "${role.name}"?`, 'Everyone loses this role.', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Delete', style: 'destructive', onPress: () => zz.attempt(() => zz.api.deleteRole(role.id)).then(onDone) },
          ])
        }
      />
    </>
  );
}

/** Role chips on a member's profile; the owner can tap to give or take roles. */
export function MemberRolesRow({ view, userId, canAssign }: { view: SessionView; userId: string; canAssign: boolean }) {
  const roles = view.roles ?? [];
  const held = view.members[userId]?.roleIds ?? [];
  if (!roles.length || (!held.length && !canAssign)) return null;
  const toggle = (id: string) => {
    const next = held.includes(id) ? held.filter((x) => x !== id) : [...held, id];
    void zz.attempt(() => zz.api.setMemberRoles(view.session.id, userId, next));
  };
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.label}>Roles</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {roles
          .filter((r) => canAssign || held.includes(r.id))
          .map((r) => {
            const on = held.includes(r.id);
            return (
              <Pressable
                key={r.id}
                disabled={!canAssign}
                onPress={() => toggle(r.id)}
                accessibilityState={{ selected: on }}
                accessibilityLabel={canAssign ? (on ? `Remove ${r.name}` : `Give ${r.name}`) : r.name}
                style={[s.row, { gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 14, borderWidth: 1, borderStyle: on ? 'solid' : 'dashed', borderColor: C.line, backgroundColor: on ? C.side : 'transparent' }]}
              >
                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: r.color ?? C.faint }} />
                <Text style={{ color: on ? C.fg : C.faint, fontSize: 13 }}>{r.name}</Text>
              </Pressable>
            );
          })}
      </View>
    </View>
  );
}
