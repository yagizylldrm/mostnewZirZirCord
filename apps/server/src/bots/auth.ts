import { createHash, randomBytes } from 'node:crypto';
import { env } from '../env';
import { prisma } from '../lib/db';
import { hashDevice, type AuthContext } from '../auth/tokens';

/**
 * Bot tokens: "zzb_" + 32 random bytes (base64url). Stored as SHA-256 only (high-entropy random
 * secrets don't need a slow hash), shown once when made or rotated, never logged.
 */
export const BOT_TOKEN_RE = /^zzb_[A-Za-z0-9_-]{43}$/;
export const newBotToken = () => `zzb_${randomBytes(32).toString('base64url')}`;
export const hashBotToken = (token: string) => createHash('sha256').update(token).digest('hex');

interface CachedBot {
  botId: string;
  tokenId: string;
  ownerId: string;
  scopes: string[];
  until: number;
}

/**
 * Short in-process cache so each bot request doesn't read the database. Rotation and deletion
 * call forgetBot(), which drops the entry at once (single API instance).
 */
const cache = new Map<string, CachedBot>();
const lastUsedWritten = new Map<string, number>();
const CACHE_MS = 30_000;
const LAST_USED_EVERY_MS = 10 * 60_000;

/** Bumped by every forgetBot(): a lookup that overlapped one may have read the old row. */
let epoch = 0;

export function forgetBot(botId: string) {
  epoch++;
  for (const [hash, c] of cache) if (c.botId === botId) cache.delete(hash);
}

async function loadToken(tokenHash: string) {
  return prisma.botToken.findUnique({
    where: { tokenHash },
    select: { id: true, botId: true, bot: { select: { ownerId: true, scopes: true, user: { select: { deletedAt: true } }, owner: { select: { deletedAt: true } } } } },
  });
}

/** The bot a token belongs to, as an auth context; null for anything not valid right now. */
export async function verifyBotToken(token: string): Promise<AuthContext | null> {
  if (!env.BOTS_ENABLED || !BOT_TOKEN_RE.test(token)) return null;
  const tokenHash = hashBotToken(token);
  let hit = cache.get(tokenHash);
  if (!hit || hit.until <= Date.now()) {
    // A rotation, scope change or deletion during the read invalidates it: read again, and
    // only cache a result no forgetBot() overlapped.
    let started = epoch;
    let row = await loadToken(tokenHash);
    if (epoch !== started) {
      started = epoch;
      row = await loadToken(tokenHash);
    }
    if (!row || row.bot.user.deletedAt || row.bot.owner.deletedAt) {
      cache.delete(tokenHash);
      return null;
    }
    if (cache.size > 5000) cache.clear();
    hit = { botId: row.botId, tokenId: row.id, ownerId: row.bot.ownerId, scopes: row.bot.scopes, until: Date.now() + CACHE_MS };
    if (epoch === started) cache.set(tokenHash, hit);
  }
  // lastUsedAt at most every 10 minutes per token (no database write per request).
  const last = lastUsedWritten.get(tokenHash) ?? 0;
  if (Date.now() - last > LAST_USED_EVERY_MS) {
    lastUsedWritten.set(tokenHash, Date.now());
    if (lastUsedWritten.size > 5000) lastUsedWritten.clear();
    prisma.botToken.updateMany({ where: { tokenHash }, data: { lastUsedAt: new Date() } }).catch(() => {});
  }
  return {
    kind: 'bot',
    userId: hit.botId,
    deviceHash: hashDevice(`bot:${hit.botId}`),
    issuedAt: Date.now(),
    bot: { ownerId: hit.ownerId, scopes: hit.scopes, tokenId: hit.tokenId },
  };
}

/** Invalid bot tokens per IP: 20 a minute, then 429 until the window ends. */
export const botFailures = (() => {
  const MAX = 20;
  const WINDOW_MS = 60_000;
  const seen = new Map<string, { n: number; start: number }>();
  const get = (ip: string) => {
    const now = Date.now();
    let e = seen.get(ip);
    if (!e || now - e.start >= WINDOW_MS) {
      e = { n: 0, start: now };
      if (seen.size > 10_000) seen.clear();
      seen.set(ip, e);
    }
    return e;
  };
  return {
    blocked: (ip: string) => get(ip).n >= MAX,
    hit: (ip: string) => void get(ip).n++,
    reset: () => seen.clear(),
  };
})();
