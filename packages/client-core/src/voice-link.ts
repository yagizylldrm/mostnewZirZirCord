import type { CallManager } from './call';
import type { ZirZirClient } from './client';

/**
 * Keeps the server told about my own mute / deafen while I'm in a call, so everyone in the
 * session sees the icons next to my name. Returns an unsubscribe function.
 */
export function linkVoiceState(zz: ZirZirClient, call: CallManager) {
  const report = () => {
    const s = call.state;
    zz.reportVoiceState(s.status === 'connected' && s.channelId ? { channelId: s.channelId, muted: !s.micEnabled, deafened: s.deafened } : null);
  };
  report();
  return call.store.subscribe(report);
}
