import type { Prisma } from '@prisma/client';
import { prisma } from './db';

/**
 * Records a security-relevant action. `meta` must never hold tokens, passwords or other secrets
 * (only ids, names and scope lists). Best effort: a failed write is logged, never fatal.
 */
export async function audit(entry: { sessionId?: string | null; actorId?: string | null; action: string; targetId?: string | null; meta?: Prisma.InputJsonValue }, tx?: Prisma.TransactionClient) {
  const data = { sessionId: entry.sessionId ?? null, actorId: entry.actorId ?? null, action: entry.action, targetId: entry.targetId ?? null, meta: entry.meta };
  try {
    await (tx ?? prisma).auditLog.create({ data });
  } catch (e) {
    if (tx) throw e; // inside a transaction the caller decides
    console.error('[audit] write failed', entry.action, e);
  }
}
