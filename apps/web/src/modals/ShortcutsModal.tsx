import { SHORTCUTS, SHORTCUT_IDS, formatCombo } from '@zirzircord/shared';
import { Button, Modal } from '../components/ui';
import { closeModal, isMac, openModal, useUi } from '../lib/zz';

export function ShortcutsModal() {
  const bindings = useUi((u) => u.shortcuts);
  const rows = [
    ...SHORTCUT_IDS.map((id) => [SHORTCUTS[id].label, bindings[id] ? formatCombo(bindings[id]!, isMac) : 'Not set']),
    ['Mark the whole server as read', 'Shift+Esc'],
  ];
  return (
    <Modal title="Keyboard shortcuts" onClose={closeModal}>
      <dl className="divide-y divide-line">
        {rows.map(([label, keys]) => (
          <div key={label} className="flex items-center justify-between gap-3 py-2 text-sm">
            <dt>{label}</dt>
            <dd className="font-mono text-xs text-muted">{keys}</dd>
          </div>
        ))}
      </dl>
      <Button variant="secondary" className="mt-3" onClick={() => openModal({ type: 'userSettings', tab: 'keybinds' })}>
        Change shortcuts
      </Button>
    </Modal>
  );
}
