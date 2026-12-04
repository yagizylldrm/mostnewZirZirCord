import type { BotScope } from '@zirzircord/shared';
import type { AuthContext } from '../auth/tokens';
import { prisma } from '../lib/db';
import { forbidden } from '../lib/errors';

/**
 * A bot's effective scopes in a session: what its owner requested ∩ what the session granted,
 * and nothing unless the session allows bots and approved this one. (Role permissions are
 * checked separately by the route, exactly as for people.) Empty for people.
 */
export async function botScopesIn(auth: AuthContext, sessionId: string): Promise<Set<string>> {
  if (auth.kind !== 'bot' || !auth.bot) return new Set();
  const sb = await prisma.sessionBot.findUnique({
    where: { sessionId_botId: { sessionId, botId: auth.userId } },
    select: { status: true, grantedScopes: true, installedById: true, session: { select: { allowBots: true } } },
  });
  if (!sb || sb.status !== 'APPROVED' || !sb.session.allowBots) return new Set();
  // Backstop for owner cleanup: nothing while the owner isn't a member of the session.
  // (Not needed for bots a session manager installed with an invite.)
  if (!sb.installedById) {
    const owner = await prisma.sessionMember.findUnique({ where: { sessionId_userId: { sessionId, userId: auth.bot.ownerId } }, select: { userId: true } });
    if (!owner) return new Set();
  }
  const banned = await prisma.sessionBan.findFirst({ where: { sessionId, userId: { in: [auth.userId, auth.bot.ownerId] } }, select: { id: true } });
  if (banned) return new Set();
  const requested = new Set(auth.bot.scopes);
  return new Set(sb.grantedScopes.filter((s) => requested.has(s)));
}

/** For routes open to bots: a bot needs `scope` in this session; people pass through. */
export async function requireBotScope(auth: AuthContext, sessionId: string, scope: BotScope) {
  if (auth.kind !== 'bot') return;
  if (!(await botScopesIn(auth, sessionId)).has(scope)) throw forbidden(`This bot can't do that here (needs ${scope})`, 'bot_scope');
}
