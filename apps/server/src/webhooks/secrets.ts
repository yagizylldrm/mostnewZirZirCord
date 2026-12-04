import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { env } from '../env';

/**
 * Two different secrets per webhook:
 * - the URL secret (`zzw_…`) is part of the webhook URL; only its sha256 is stored;
 * - the signing secret (`zzs_…`) is a GitHub-style HMAC key; it must be readable to check
 *   signatures, so it is stored AES-256-GCM encrypted with a key derived from JWT_SECRET.
 * Neither is ever logged or shown again after it is created.
 */
export const newUrlSecret = () => `zzw_${randomBytes(32).toString('base64url')}`;
export const newSigningSecret = () => `zzs_${randomBytes(32).toString('base64url')}`;
export const URL_SECRET_RE = /^zzw_[A-Za-z0-9_-]{43}$/;
export const hashSecret = (s: string) => createHash('sha256').update(s).digest('hex');

/** Constant-time comparison of two hex digests. */
export function sameHash(a: string, b: string) {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}

const key = () => Buffer.from(hkdfSync('sha256', env.JWT_SECRET, 'zirzircord', 'webhook-signing-secret', 32));

export function encryptSecret(plain: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1:${iv.toString('base64url')}:${c.getAuthTag().toString('base64url')}:${data.toString('base64url')}`;
}

export function decryptSecret(stored: string) {
  const [v, iv, tag, data] = stored.split(':');
  if (v !== 'v1' || !iv || !tag || !data) throw new Error('bad secret format');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
}

/** GitHub's `X-Hub-Signature-256: sha256=<hex hmac of the raw body>`, checked in constant time. */
export function validGithubSignature(secret: string, rawBody: Buffer, header: string | undefined) {
  if (!header?.startsWith('sha256=')) return false;
  const want = createHmac('sha256', secret).update(rawBody).digest('hex');
  const got = header.slice(7);
  return /^[0-9a-f]{64}$/.test(got) && sameHash(want, got);
}

/** Webhook URLs carry a secret: replace it in anything that gets logged. */
export function maskWebhookUrl(url: string | undefined) {
  // Any spelling of the id (percent-encoded, upper case…): the segment after it is masked.
  return (url ?? '').replace(/(\/hooks\/[^/?#]+\/)[^/?#]+/gi, '$1[secret]');
}
