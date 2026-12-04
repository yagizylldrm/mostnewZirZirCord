import { HeadphoneOff, MicOff } from 'lucide-react';
import { cx } from './ui';

/**
 * Discord-style icons next to someone in a voice channel: a crossed mic when muted, crossed
 * headphones when deafened. Grey when they did it themselves, red when a moderator muted them.
 */
export function VoiceStatusIcons({
  muted,
  deafened,
  serverMuted,
  size = 14,
  className,
  selfTone = 'text-muted',
}: {
  muted?: boolean;
  deafened?: boolean;
  serverMuted?: boolean;
  size?: number;
  className?: string;
  /** Colour of the self-set icons (grey by default; lighter on video). */
  selfTone?: string;
}) {
  if (!muted && !deafened && !serverMuted) return null;
  return (
    <span className={cx('flex shrink-0 items-center gap-1', className)}>
      {serverMuted ? (
        <MicOff size={size} className="text-danger" aria-label="Muted by a moderator">
          <title>Muted by a moderator</title>
        </MicOff>
      ) : (
        muted && (
          <MicOff size={size} className={selfTone} aria-label="Muted">
            <title>Muted</title>
          </MicOff>
        )
      )}
      {deafened && (
        <HeadphoneOff size={size} className={selfTone} aria-label="Deafened">
          <title>Deafened</title>
        </HeadphoneOff>
      )}
    </span>
  );
}
