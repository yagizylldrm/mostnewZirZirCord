import { ROLE_PERMISSIONS, type RoleDTO, type SessionAction } from '@zirzircord/shared';
import type { SessionView } from '@zirzircord/client-core';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button, Field, cx, inputCls } from '../components/ui';
import { zz } from '../lib/zz';

const SWATCHES = ['#e74c3c', '#e67e22', '#f1c40f', '#2ecc71', '#1abc9c', '#3498db', '#9b59b6', '#e91e63', '#95a5a6'];

/** Owner-only: create, edit, order and delete custom roles. Members get roles from their profile card. */
export function RolesSettings({ view }: { view: SessionView }) {
  const roles = view.roles ?? [];
  const [editing, setEditing] = useState<string | null>(roles[0]?.id ?? null);
  const role = roles.find((r) => r.id === editing) ?? null;
  const holders = (id: string) => Object.values(view.members).filter((m) => m.roleIds?.includes(id)).length;

  const create = async () => {
    const r = await zz.attempt(() => zz.api.createRole(view.session.id, { name: 'New role', color: null, permissions: [] }));
    if (r) setEditing(r.role.id);
  };
  const move = (i: number, delta: number) => {
    const ids = roles.map((r) => r.id);
    const j = i + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    void zz.attempt(() => zz.api.orderRoles(view.session.id, ids));
  };

  return (
    <div className="flex flex-col gap-4 md:flex-row">
      <div className="space-y-1 md:w-56">
        <p className="mb-2 text-xs text-muted">Higher roles outrank lower ones. Name colour comes from someone’s highest coloured role.</p>
        {roles.map((r, i) => (
          <div
            key={r.id}
            className={cx('group flex items-center gap-2 rounded-md px-2 py-1.5', editing === r.id ? 'bg-field' : 'hover:bg-hover')}
          >
            <button className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm" onClick={() => setEditing(r.id)}>
              <span className="size-3 shrink-0 rounded-full border border-line" style={{ background: r.color ?? 'transparent' }} />
              <span className="truncate" style={{ color: r.color ?? undefined }}>
                {r.name}
              </span>
              <span className="ml-auto text-[11px] text-faint">{holders(r.id)}</span>
            </button>
            <button className="rounded p-0.5 text-muted hover:text-fg disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${r.name} up`}>
              <ArrowUp size={14} />
            </button>
            <button className="rounded p-0.5 text-muted hover:text-fg disabled:opacity-30" disabled={i === roles.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${r.name} down`}>
              <ArrowDown size={14} />
            </button>
          </div>
        ))}
        <Button variant="secondary" className="mt-2 w-full" onClick={create}>
          <Plus size={16} /> Create role
        </Button>
      </div>
      <div className="min-w-0 flex-1">
        {role ? <RoleEditor key={role.id} role={role} /> : <p className="text-sm text-muted">No roles yet. Create one to give people a colour and extra permissions.</p>}
      </div>
    </div>
  );
}

function RoleEditor({ role }: { role: RoleDTO }) {
  const [name, setName] = useState(role.name);
  const [color, setColor] = useState<string | null>(role.color);
  const [perms, setPerms] = useState<SessionAction[]>(role.permissions);
  // Someone else's save (or a reorder) arrives live: follow it unless I'm mid-edit.
  useEffect(() => {
    setName(role.name);
    setColor(role.color);
    setPerms(role.permissions);
  }, [role.name, role.color, role.permissions]);
  const dirty = name.trim() !== role.name || color !== role.color || perms.length !== role.permissions.length || perms.some((p) => !role.permissions.includes(p));

  const save = () => zz.attempt(() => zz.api.updateRole(role.id, { name: name.trim(), color, permissions: perms })).then((r) => r && zz.notify('Role saved', 'success'));
  const remove = () => confirm(`Delete the role "${role.name}"? Everyone loses it.`) && zz.attempt(() => zz.api.deleteRole(role.id));

  return (
    <div className="space-y-4">
      <Field label="Name">
        <input className={inputCls} value={name} maxLength={32} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div>
        <div className="mb-1 text-xs font-bold text-muted uppercase">Colour</div>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Colour">
          <button
            onClick={() => setColor(null)}
            className={cx('h-7 rounded-md border px-2 text-xs', color === null ? 'border-brand text-fg' : 'border-line text-muted')}
          >
            None
          </button>
          {SWATCHES.map((c) => (
            <button
              key={c}
              onClick={() => setColor(c)}
              aria-label={`Colour ${c}`}
              className={cx('size-7 rounded-full border-2', color === c ? 'border-white' : 'border-transparent')}
              style={{ background: c }}
            />
          ))}
          <label className="flex items-center gap-1 text-xs text-muted">
            <input type="color" value={color ?? '#99aab5'} onChange={(e) => setColor(e.target.value)} className="size-7 cursor-pointer rounded bg-transparent" aria-label="Custom colour" />
            Custom
          </label>
        </div>
      </div>
      <div>
        <div className="mb-1 text-xs font-bold text-muted uppercase">Permissions</div>
        <div className="divide-y divide-line rounded-lg bg-side">
          {ROLE_PERMISSIONS.map((p) => (
            <label key={p.action} className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm">
              {p.label}
              <input
                type="checkbox"
                checked={perms.includes(p.action)}
                onChange={(e) => setPerms((cur) => (e.target.checked ? [...cur, p.action] : cur.filter((x) => x !== p.action)))}
                className="size-4 accent-brand"
              />
            </label>
          ))}
        </div>
        <p className="mt-1 text-[11px] text-faint">
          People can only use moderation permissions on members ranked below them. Owner-only actions (deleting the session, roles, code…) can’t be given away.
        </p>
      </div>
      <div className="flex justify-between">
        <Button variant="danger" onClick={remove}>
          <Trash2 size={16} /> Delete role
        </Button>
        <Button disabled={!dirty || !name.trim()} onClick={save}>
          Save
        </Button>
      </div>
    </div>
  );
}
