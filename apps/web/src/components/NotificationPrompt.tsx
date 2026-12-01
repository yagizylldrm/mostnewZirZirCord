import { BellRing, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { enableNotifications, notificationPermission } from '../lib/notify';
import { Button } from './ui';

const KEY = 'zz.notifyPrompt';

/**
 * Asked once after signing in: turn on notifications (browsers only allow the permission
 * prompt from a click, so this is a card with a button rather than an automatic popup).
 */
export function NotificationPrompt() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    let dismissed = false;
    try {
      dismissed = localStorage.getItem(KEY) === 'done';
    } catch {}
    if (dismissed) return;
    void notificationPermission().then((p) => setShow(p === 'default'));
  }, []);
  if (!show) return null;
  const done = () => {
    setShow(false);
    try {
      localStorage.setItem(KEY, 'done');
    } catch {}
  };
  return (
    <div role="dialog" aria-label="Turn on notifications" className="mx-3 mt-3 flex items-center gap-3 rounded-lg bg-brand/15 px-3 py-2.5 text-sm">
      <BellRing size={20} className="shrink-0 text-brand" />
      <span className="flex-1">Turn on notifications to hear about messages and @mentions, also when ZirZirCord is in the background or closed.</span>
      <Button
        className="shrink-0"
        onClick={async () => {
          await enableNotifications();
          done();
        }}
      >
        Turn on
      </Button>
      <button onClick={done} className="shrink-0 rounded p-1 text-muted hover:text-fg" aria-label="Not now" title="Not now">
        <X size={16} />
      </button>
    </div>
  );
}
