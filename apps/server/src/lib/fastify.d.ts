import 'fastify';
import type { AuthContext } from '../auth/tokens';
import type { IO, SessionHub } from '../sessions/hub';

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: (req: FastifyRequest) => Promise<void>;
    hub: SessionHub;
    io: IO;
  }
  interface FastifyRequest {
    auth: AuthContext;
    /** Sent the bot client id (X-ZZ-Client: bot/…). */
    botClient: boolean;
  }
  interface FastifyContextConfig {
    /** This route may be used by bot accounts (default-deny for everything else). */
    bot?: boolean;
  }
}
