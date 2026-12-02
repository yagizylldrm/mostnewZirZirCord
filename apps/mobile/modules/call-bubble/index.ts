import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';

export interface BubbleState {
  /** Shown in the call notification, e.g. "General · My session". */
  title: string;
  /** Last speaker's picture (falls back to the initials). */
  avatarUrl: string | null;
  initials: string;
  muted: boolean;
  deafened: boolean;
  speaking: boolean;
  /** Push-to-talk mode: the bubble gets a hold-to-talk button. */
  ptt: boolean;
}

export type BubbleAction = 'leave' | 'mute' | 'deafen' | 'pttDown' | 'pttUp';

interface CallBubbleNative {
  canDrawOverlays(): boolean;
  openOverlaySettings(): void;
  /** Starts the call's foreground service (notification with Mute / Leave). */
  start(state: BubbleState): void;
  update(state: BubbleState): void;
  /** Shows / hides the bubble over other apps (needs the overlay permission). */
  setBubbleVisible(visible: boolean): void;
  stop(): void;
  addListener(event: 'onAction', listener: (e: { action: BubbleAction }) => void): { remove(): void };
}

/** null on iOS, in Expo Go, or in builds made before the module existed. */
export const CallBubble: CallBubbleNative | null = Platform.OS === 'android' ? requireOptionalNativeModule<CallBubbleNative>('CallBubble') : null;
