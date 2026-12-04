# Bot platform: final report (Faz 0–6)

All phases are merged into `main`. Nothing was deployed: production API, Vercel, Supabase, Oracle/CachyOS services, LiveKit production, production `.env`, npm and releases were not touched. Details per phase: [bot-platform-progress.md](bot-platform-progress.md). User docs: [bots.md](bots.md).

## Phases and PRs

| Phase | PR | Merge commit |
|---|---|---|
| 0A Login, socket, moderation security | #22 | `c14a04c` |
| Test isolation | #23 | `e464b53` |
| 0C CI, gitleaks, pinned Actions | #24 | `11beee7` |
| 0B Refresh token families, revocation | #25 | `edfa96e` |
| 0D Deploy config safety, bot auth base | #26 | `b6a9c4b` |
| 1 Bot core (accounts, tokens, approval, scopes) | #27 | `98cf618` |
| 2 Gateway, REST, SDK | #28 | `2f2bbb2` |
| 3 Voice bots | #29 | `deadd9a` |
| 4 Slash commands | #30 | `f489900` |
| 5 Webhooks | #31 | `e4096c6` |
| 6 Invites, installs, session admin | #32 | `a385e18` |

Every phase: typecheck, tests, build, green CI (checks, mobile, secrets), at least two Codex review rounds plus a verification, all P0/P1 fixed before merge, merged with `--admin --match-head-commit` on the reviewed commit (the one exception is noted in the progress log).

## Tests

- Server (isolated `*_test` Postgres, Redis db 15, local LiveKit): **191** tests in 20 files, including real LiveKit connections for voice bots.
- Shared package: **70**. Deploy script library: **7**. Total **268**, all passing.
- Fault-injection and race tests: failed access refresh, failed deletion, session close vs refresh, voice read vs revoke, failing LiveKit room calls, concurrent command list replacement.
- Browser checks against a local dev server: slash command picker, public and ephemeral answers, unknown/invalid commands kept as drafts.

## Security assessment

- **Authentication:** bot tokens `zzb_` (32 random bytes) stored as sha256; shown once; rotation/deletion revoke at once (cache invalidation is race-safe). `Authorization: Bot` only on routes marked `config.bot` (default deny); a person's token never works as a bot and vice versa. Everything is off unless `BOTS_ENABLED=true`.
- **Authorization:** effective scopes = owner-requested ∩ session-granted, only while the session allows bots and approved/installed the bot, and the owner is a member (unless installed) and neither is banned; role permissions apply on top. Bots can't be owners, moderators or heirs, and can't keep sessions or voice alive.
- **Realtime:** bot sockets never join people's rooms; they receive events only through scope-checked bot rooms; access changes apply live; failures disconnect (fail closed); receive-only, 2 connections per bot, connection and invalid-token limits.
- **Voice:** grants from scopes (listen = subscribe, speak = microphone only), 2-minute tokens bound to the API token generation, re-checked on join (signed webhook) and every few seconds; removals retried.
- **Commands:** values validated server-side; answers only by the invoked bot, 15 minutes, 5 times; public answers follow message rules (mentions, timeouts, spam); ephemeral answers only to a caller who can still see the channel.
- **Webhooks:** URL secret (sha256) and GitHub signing secret (AES-256-GCM, HMAC over the raw body) are separate; secrets masked in logs; 404 on mismatch; per-IP guessing and per-webhook limits; never `@everyone`; webhook accounts can't sign in or hold roles.
- **Known limits:** a bot owner can record whatever the bot receives; `voice.listen` also covers cameras/screens (LiveKit has no audio-only subscribe right); LiveKit outages delay voice removals until it's back; the proxy's access logs may contain webhook URLs.

## SDK usage

```ts
import { ZirZirBot } from '@zirzircord/bot-sdk';

const bot = new ZirZirBot({ token: process.env.BOT_TOKEN!, apiUrl: process.env.API_URL! });
bot.on('messageCreate', async (m) => {
  if (m.authorId !== bot.user?.id && m.content === '!ping') await bot.reply(m, 'pong');
});
bot.on('commandInvoke', (i) => i.name === 'ping' && i.reply('pong', { ephemeral: true }));
await bot.connect();
await bot.setCommands([{ name: 'ping', description: 'Check the bot', options: [] }]);
```

Examples in `packages/bot-sdk/examples/`: `ping-bot.ts` (messages), `command-bot.ts` (slash commands), `music-bot.ts` (voice, ffmpeg, per-session queues). The SDK is a workspace package; it isn't published.

## New environment variables

| Variable | Default | Notes |
|---|---|---|
| `BOTS_ENABLED` | `false` | Turns on bots and webhooks. Added to the server `.env` by the deploy script without touching other settings. |

No other new variables. Webhook signing secrets are encrypted with a key derived from `JWT_SECRET`: rotating `JWT_SECRET` makes existing signing secrets unreadable (create new ones).

## Migrations (all additive)

1. `20261204120000_refresh_token_families` (0B)
2. `20261205120000_bots` (Faz 1)
3. `20261206120000_bot_commands` (Faz 4)
4. `20261207120000_webhooks` (Faz 5)
5. `20261208120000_bot_ecosystem` (Faz 6)

## Production deployment order (for you to run, when ready)

1. Back up the Supabase database.
2. Deploy the API (`npm run deploy:api`; it keeps the server `.env` and adds `BOTS_ENABLED=false`). Prisma applies the migrations above at start.
3. Check `/health`, sign in, send a message, join voice (bots still off).
4. Deploy the web app (Vercel). New desktop/mobile builds are optional (older clients keep working; mobile lacks the command picker).
5. Configure the proxy (Caddy) not to log request paths for `/hooks/*` before enabling webhooks.
6. Set `BOTS_ENABLED=true` in the server `.env`, restart the API.
7. Optionally pin production LiveKit (`infra/docker-compose.prod.yml` uses `latest`; v1.13.11 is what was tested).

## Rollback

- **Fast:** set `BOTS_ENABLED=false` and restart. All bot and webhook routes, sockets and voice tokens stop; data stays.
- **Code:** redeploy the previous API image/commit. The migrations are additive, so the old code runs on the new schema; no down-migration is needed. (Restore the backup only if data itself must go back.)
- **Web:** promote the previous Vercel deployment.

## Manual verification checklist

- [ ] With `BOTS_ENABLED=false`: bot tokens get 401, `/hooks/*` 404, nothing new visible except settings tabs.
- [ ] Create a bot (User settings → Bots), copy the token once, rotate it, delete it.
- [ ] Allow bots in a session; join a bot with the code; approve with a subset of scopes; it reads/writes only what was granted.
- [ ] Run `examples/ping-bot.ts` and `command-bot.ts` against the server; `/ping`, `/roll 20`, ephemeral `/whoami`.
- [ ] Revoke a scope / remove the bot / ban its owner: it stops at once (socket and REST).
- [ ] Voice: `music-bot.ts` joins only while someone is present, plays, is removed on revoke or when everyone leaves.
- [ ] Webhook: create one, `curl` a message, rotate the URL, add a signing secret and send a GitHub test delivery; check the proxy logs don't show the secret.
- [ ] Invite: create an invite, install it in a session where the owner isn't a member, set a nickname, turn a command off.
