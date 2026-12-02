import type { PushDevice } from '@prisma/client';
import type { NotificationDTO } from '@zirzircord/shared';
import { SignJWT, importPKCS8 } from 'jose';
import webpush from 'web-push';
import { env } from '../env';
import { prisma } from '../lib/db';

/**
 * Push notifications for devices that don't have the app open:
 *  - browsers: Web Push (VAPID; the payload is end-to-end encrypted to the browser)
 *  - Android: Firebase Cloud Messaging HTTP v1 (service account)
 * Tokens the push service says are gone are deleted.
 */

export const webPushEnabled = () => !!(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
export const fcmEnabled = () => !!env.FCM_SERVICE_ACCOUNT_JSON;

let vapidSet = false;
function setupVapid() {
  if (vapidSet || !webPushEnabled()) return;
  webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY!, env.VAPID_PRIVATE_KEY!);
  vapidSet = true;
}

/** Only known browser push services may receive server-side requests. */
export function isTrustedPushEndpoint(endpoint: unknown): boolean {
  if (typeof endpoint !== 'string') return false;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return false;
    const host = url.hostname;
    return host === 'fcm.googleapis.com' ||
      host === 'updates.push.services.mozilla.com' ||
      host === 'web.push.apple.com' ||
      host.endsWith('.push.apple.com') ||
      host.endsWith('.notify.windows.com');
  } catch {
    return false;
  }
}

const title = (n: NotificationDTO) => `${n.authorName} · #${n.channelName}`;

/** Returns false when the subscription is gone for good. */
async function sendWeb(device: PushDevice, n: NotificationDTO): Promise<boolean> {
  setupVapid();
  try {
    const sub = JSON.parse(device.token);
    if (!isTrustedPushEndpoint(sub?.endpoint)) return false;
    const payload = JSON.stringify({ title: title(n), body: `${n.sessionName}: ${n.text}`, icon: n.authorAvatarUrl, tag: n.channelId, data: { sessionId: n.sessionId, channelId: n.channelId } });
    await webpush.sendNotification(sub, payload, { TTL: 60 * 60, timeout: 10_000, urgency: n.isMention ? 'high' : 'normal', topic: n.channelId.replace(/-/g, '').slice(0, 32) });
    return true;
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode;
    return !(status === 404 || status === 410 || err instanceof SyntaxError);
  }
}

// ---- FCM ----

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}
let account: ServiceAccount | null = null;
let accessToken: { value: string; expires: number } | null = null;

function serviceAccount(): ServiceAccount {
  if (!account) account = JSON.parse(Buffer.from(env.FCM_SERVICE_ACCOUNT_JSON!, 'base64').toString('utf8')) as ServiceAccount;
  return account;
}

/** OAuth access token for FCM, from the service account (cached until shortly before it expires). */
async function fcmAccessToken(): Promise<string> {
  if (accessToken && accessToken.expires > Date.now() + 60_000) return accessToken.value;
  const sa = serviceAccount();
  const key = await importPKCS8(sa.private_key, 'RS256');
  const now = Math.floor(Date.now() / 1000);
  const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuer(sa.client_email)
    .setAudience(env.FCM_TOKEN_URL)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(key);
  const res = await fetch(env.FCM_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`FCM auth failed (${res.status})`);
  const body = (await res.json()) as { access_token: string; expires_in: number };
  accessToken = { value: body.access_token, expires: Date.now() + body.expires_in * 1000 };
  return accessToken.value;
}

async function sendAndroid(device: PushDevice, n: NotificationDTO): Promise<boolean> {
  const sa = serviceAccount();
  const res = await fetch(`${env.FCM_API_URL}/v1/projects/${sa.project_id}/messages:send`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${await fcmAccessToken()}` },
    body: JSON.stringify({
      message: {
        token: device.token,
        notification: { title: title(n), body: `${n.sessionName}: ${n.text}` },
        data: { sessionId: n.sessionId, channelId: n.channelId, messageId: n.messageId },
        android: {
          priority: 'high',
          collapse_key: n.channelId,
          notification: { tag: n.channelId, channel_id: n.isMention ? 'mentions' : 'messages' },
        },
      },
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (res.ok) return true;
  const text = await res.text().catch(() => '');
  // The token was unregistered (app uninstalled / data cleared) or is malformed.
  return !(res.status === 404 || /UNREGISTERED|registration-token-not-registered|INVALID_ARGUMENT/.test(text));
}

/** Sends one notification to the given devices; forgets dead ones. */
export async function pushToDevices(devices: PushDevice[], n: NotificationDTO) {
  const dead: string[] = [];
  const used: string[] = [];
  await Promise.all(
    devices.map(async (d) => {
      try {
        const alive = d.platform === 'web' ? webPushEnabled() && (await sendWeb(d, n)) : d.platform === 'android' && fcmEnabled() ? await sendAndroid(d, n) : true;
        (alive ? used : dead).push(d.id);
      } catch (err) {
        console.warn('[push]', d.platform, (err as Error).message);
      }
    }),
  );
  if (dead.length) await prisma.pushDevice.deleteMany({ where: { id: { in: dead } } });
  if (used.length) await prisma.pushDevice.updateMany({ where: { id: { in: used } }, data: { lastUsedAt: new Date() } });
}

/** Runs tasks with at most `limit` in flight. */
export async function pool<T>(items: T[], limit: number, run: (item: T) => Promise<unknown>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) await run(items[i++]).catch(() => {});
    }),
  );
}
