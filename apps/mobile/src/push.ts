import * as Notifications from 'expo-notifications';
import { AppState, Platform } from 'react-native';
import { nav } from './nav';
import { zz } from './zz';

/**
 * Android push (FCM): the server pushes when this phone doesn't have the app open in the
 * foreground. Tapping a notification opens that chat, also when the app was closed.
 */

// While the app is open the server doesn't push (the in-app toast shows it), so anything that
// still arrives in the foreground is shown quietly.
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: false, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
});

let channelsReady = false;
async function ensureChannels() {
  if (channelsReady || Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync('messages', { name: 'Messages', importance: Notifications.AndroidImportance.DEFAULT });
  await Notifications.setNotificationChannelAsync('mentions', { name: 'Mentions', importance: Notifications.AndroidImportance.HIGH, vibrationPattern: [0, 60, 80, 60] });
  channelsReady = true;
}

/** Asks for permission (Android 13+ shows a prompt; asked once after signing in) and registers this phone. */
export async function registerPush(): Promise<void> {
  if (Platform.OS !== 'android') return; // iOS push needs an Apple developer account (not set up yet)
  await ensureChannels();
  const { fcm } = await zz.api.pushConfig();
  if (!fcm) return;
  let { status } = await Notifications.getPermissionsAsync();
  if (status !== 'granted') status = (await Notifications.requestPermissionsAsync()).status;
  if (status !== 'granted') return;
  const token = await Notifications.getDevicePushTokenAsync();
  if (token.type === 'android' && typeof token.data === 'string') await zz.api.registerPushDevice('android', token.data);
}

function openFrom(response: Notifications.NotificationResponse | null) {
  const data = response?.notification.request.content.data as { sessionId?: string; channelId?: string } | undefined;
  if (!data?.sessionId || !data.channelId) return;
  void zz.attempt(() => zz.openFromNotification(data.sessionId!, data.channelId!)).then(() => nav.setState({ wantTab: 'chat' }));
}

/** Tap handling + telling the server whether this app shows notifications itself (foreground) or needs push. */
export function startPushHandling() {
  const tapped = Notifications.addNotificationResponseReceivedListener(openFrom);
  // Opened by tapping a notification while the app was closed.
  void Notifications.getLastNotificationResponseAsync().then((r) => {
    if (r) setTimeout(() => openFrom(r), 500);
  });
  zz.setNotifyLocally(AppState.currentState === 'active');
  const state = AppState.addEventListener('change', (s) => zz.setNotifyLocally(s === 'active'));
  return () => {
    tapped.remove();
    state.remove();
  };
}
