import { Hash, Server, Volume2 } from 'lucide-react';
import { useState } from 'react';
import { Modal, cx, inputCls } from '../components/ui';
import { openChannel } from '../lib/actions';
import { quickMatches } from '../lib/navigation';
import { closeModal, useApp, zz } from '../lib/zz';

export function QuickSwitcher() {
  const { sessions, sidebar } = useApp((s) => ({ sessions: s.sessions, sidebar: s.sidebar }));
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);

  const channels = Object.values(sessions).flatMap((v) =>
    v.channels.map((c) => ({ key: c.id, name: c.name, hint: v.session.name, icon: c.type === 'VOICE' ? Volume2 : Hash, open: () => openChannel(c) })),
  );
  // Servers you aren't inside yet: opening one enters it.
  const others = new Map([...sidebar.setSessions, ...sidebar.openSessions].filter((i) => !sessions[i.session.id]).map((i) => [i.session.id, i.session]));
  const servers = [...Object.values(sessions).map((v) => v.session), ...others.values()].map((s) => ({
    key: s.id,
    name: s.name,
    hint: 'Server',
    icon: Server,
    open: async () => {
      if (sessions[s.id]) zz.setActiveSession(s.id);
      else await zz.attempt(() => zz.enterSession(s.id));
    },
  }));
  const results = quickMatches([...channels, ...servers], query).slice(0, 10);
  const pick = (i: number) => {
    const item = results[i];
    if (!item) return;
    closeModal();
    void item.open();
  };

  return (
    <Modal title="Find a channel or server" onClose={closeModal}>
      <input
        autoFocus
        className={inputCls}
        placeholder="Where to?"
        aria-label="Search channels and servers"
        value={query}
        onChange={(e) => (setQuery(e.target.value), setSelected(0))}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const n = results.length;
            if (n) setSelected((i) => (i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
          } else if (e.key === 'Enter') {
            e.preventDefault();
            pick(selected);
          }
        }}
      />
      <div className="mt-2 space-y-0.5" role="listbox">
        {results.map((r, i) => (
          <button
            key={r.key}
            role="option"
            aria-selected={i === selected}
            onMouseEnter={() => setSelected(i)}
            onClick={() => pick(i)}
            className={cx('flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm', i === selected && 'bg-hover')}
          >
            <r.icon size={16} className="shrink-0 text-muted" />
            <span className="min-w-0 flex-1 truncate">{r.name}</span>
            <span className="truncate text-xs text-muted">{r.hint}</span>
          </button>
        ))}
        {results.length === 0 && <p className="px-2.5 py-2 text-sm text-muted">Nothing matches.</p>}
      </div>
    </Modal>
  );
}
