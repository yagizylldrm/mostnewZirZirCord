import { useEffect, useState } from 'react';
import { Button, ToggleRow } from '../components/ui';
import type { DesktopUpdates, UpdateStatus } from '../lib/desktop';
import { zz } from '../lib/zz';

function describe(s: UpdateStatus): string {
  switch (s.state) {
    case 'upToDate':
      return 'You have the latest version.';
    case 'busy':
      return 'An update is already being checked or downloaded. Try again in a moment.';
    case 'available':
      return `ZirZirCord ${s.version} is available.`;
    case 'manual':
      return `ZirZirCord ${s.version} is available. Download the new Flatpak from the releases page and reinstall it.`;
    case 'installed':
      return `ZirZirCord ${s.version} is installed. Restart to use it.`;
  }
}

export function UpdateSettings({ updates }: { updates: DesktopUpdates }) {
  const [info, setInfo] = useState<{ version: string; autoUpdate: boolean } | null>(null);
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [busy, setBusy] = useState<'check' | 'install' | null>(null);
  useEffect(() => {
    updates.info().then(setInfo, () => zz.notify('Could not read the update settings', 'error'));
  }, [updates]);

  const run = async (kind: 'check' | 'install') => {
    setBusy(kind);
    try {
      setStatus(await (kind === 'check' ? updates.check() : updates.install()));
    } catch {
      zz.notify(kind === 'check' ? 'Could not check for updates. Check your connection.' : 'The update could not be installed.', 'error');
    }
    setBusy(null);
  };
  const toggle = async (autoUpdate: boolean) => {
    try {
      await updates.setAuto(autoUpdate);
      setInfo((i) => i && { ...i, autoUpdate });
    } catch {
      zz.notify('Could not save the setting', 'error');
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">{info ? `ZirZirCord ${info.version}` : 'Loading…'}</p>
      <ToggleRow
        title="Update automatically"
        desc="Downloads and installs new versions when the app starts. Off: you only get told about them."
        checked={info?.autoUpdate ?? true}
        disabled={!info}
        onChange={toggle}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" disabled={!!busy} onClick={() => run('check')}>
          {busy === 'check' ? 'Checking…' : 'Check for updates'}
        </Button>
        {status?.state === 'available' && (
          <Button type="button" disabled={!!busy} onClick={() => run('install')}>
            {busy === 'install' ? 'Installing…' : 'Install update'}
          </Button>
        )}
        {status?.state === 'installed' && (
          <Button type="button" onClick={() => updates.restart().catch(() => zz.notify('Could not restart', 'error'))}>
            Restart now
          </Button>
        )}
      </div>
      {status && (
        <p role="status" className="text-sm">
          {describe(status)}
        </p>
      )}
    </div>
  );
}
