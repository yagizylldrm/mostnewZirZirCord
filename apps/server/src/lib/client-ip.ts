import { env } from '../env';

/**
 * The client IP for a raw request (Socket.IO handshakes), with the same TRUST_PROXY rule as
 * Fastify's `req.ip`: N trusts the N nearest proxy hops, 'true' all of them, 'false' none.
 */
export function clientIp(remote: string | undefined, forwardedFor: string | string[] | undefined): string {
  const addr = remote ?? 'unknown';
  const xff = (Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const chain = [...xff, addr]; // nearest hop last
  if (/^\d+$/.test(env.TRUST_PROXY)) return chain[Math.max(0, chain.length - 1 - Number(env.TRUST_PROXY))];
  return env.TRUST_PROXY === 'false' ? addr : chain[0];
}
