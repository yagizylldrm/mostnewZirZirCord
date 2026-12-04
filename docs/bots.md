# Bots

Bots are separate accounts owned by a registered user. The feature is off unless the server sets `BOTS_ENABLED=true`.

## Creating a bot
1. Open **User settings → Bots**, pick a name and the scopes it may ask for.
2. Copy the token. It is shown once; only a hash is stored. **Rotate** issues a new one and disconnects the bot.
3. Each user can own at most 5 bots.

## Scopes
| Scope | Allows |
|---|---|
| `messages.read` | Read text channel history |
| `messages.write` | Send messages |
| `members.read` | See the member list |
| `voice.connect` | Join voice |
| `voice.listen` | Receive what is shared in voice: audio, and cameras or screens if on |
| `voice.speak` | Publish audio |
| `moderation` | Moderation actions its role allows |

A bot's effective scopes in a session are the scopes its owner requested **and** the session granted. Role permissions still apply.

## Adding a bot to a session
- The session must turn on **Allow bots** (Session settings → Bots). It is off by default.
- The bot's owner must be a member. The bot joins with the session's invite code:

```bash
curl -X POST "$API/sessions/join" \
  -H "Authorization: Bot $BOT_TOKEN" -H "X-ZZ-Client: bot/1.0" \
  -H "Content-Type: application/json" -d '{"code":"ABCD1234"}'
```

- With **Require approval** on (the default), the bot waits as `PENDING` until someone with the *Manage bots* permission approves it and grants scopes.

## Installing a bot with an invite
Instead of joining with the session code (which needs its owner to be a member), a bot can be **installed** by someone who manages bots in the session:

1. The owner makes an invite code in User settings → Bots → *Invite code* (`zzi_…`, valid 7 days, shown once; at most 10 open per bot).
2. A session manager pastes it in Session settings → Bots, sees what the bot asks for, picks what it may do here (a subset) and installs it. "Allow bots" must be on.

An installed bot stays when its owner isn't (or stops being) a member, but banning the owner or the bot removes it. Managers can also give a bot a nickname in the session, turn single commands off, and give it custom roles: e.g. a role with *Delete any message* plus the `moderation` scope lets it delete others' messages.

## REST
All requests send `Authorization: Bot <token>` and `X-ZZ-Client: bot/<version>`. Only routes open to bots answer; others return 403 `bot_forbidden`.

| Route | Needs |
|---|---|
| `GET /bots/@me` | — |
| `GET /bots/@me/sessions` | — (sessions, scopes and channels the bot can see) |
| `POST /sessions/join` | — |
| `GET /channels/:id/messages` | `messages.read` |
| `POST /channels/:id/messages` | `messages.write` |
| `PATCH /messages/:id` (own) | `messages.write` |
| `DELETE /messages/:id` | own: `messages.write`; others: `moderation` + role rank |
| `PUT`/`DELETE /messages/:id/reactions/:emoji` | `messages.write` |
| `GET /sessions/:id/members` | `members.read` |

Rate limits are per token (300 requests a minute overall, 30 messages per 10 s per channel route). A 429 carries `Retry-After`. Invalid tokens are limited per IP.

## Gateway (live events)
Connect with Socket.IO, `auth: { token: "zzb_…", client: "bot/<version>" }`. A bot may have 2 connections at once. The connection is receive-only: anything the bot sends is ignored, and flooding disconnects it.

| Event | When / needs |
|---|---|
| `bot:ready` | once after connecting: `{ user, sessions: [{ sessionId, name, scopes, channels }] }` |
| `bot:session` | access in a session changed (approved, scopes, channels, name) |
| `bot:session_removed` | the bot can no longer see that session |
| `message:new` / `message:updated` / `message:deleted` / `reaction:update` | `messages.read`, channels it isn't banned from |
| `member:upsert` / `member:removed` / `user:updated` | `members.read` |
| `voice:state` | `voice.connect` |
| `bot:error` | the server is closing the connection (e.g. too many connections) |

Bots never receive people-only events (typing, presence, notifications, settings). Access changes apply at once, without reconnecting. Rotating the token or deleting the bot disconnects it.

## SDK
`packages/bot-sdk` (`@zirzircord/bot-sdk`, in this repository only) wraps both:

```ts
import { ZirZirBot } from '@zirzircord/bot-sdk';

const bot = new ZirZirBot({ token: process.env.BOT_TOKEN!, apiUrl: 'https://api.example.com' });
bot.on('messageCreate', async (m) => {
  if (m.authorId !== bot.user?.id && m.content === '!ping') await bot.reply(m, 'pong');
});
await bot.connect();
```

It reconnects with backoff, retries 429/503 after `Retry-After`, and throws `ZirZirApiError` (`status`, `code`). See `packages/bot-sdk/examples/`.

## Slash commands
A bot registers up to 25 commands (`PUT /bots/@me/commands`, the whole list at once; `GET` reads it). Each has a name (`a-z 0-9 - _`, max 32), a description and up to 10 options of type `string`, `integer`, `boolean` or `user` (required ones first).

- People see the commands of bots that currently work in the session (`GET /sessions/:id/commands`) and run them from the message box: type `/`, pick one, add values (`/roll 20` or `/roll sides:20`).
- `POST /channels/:id/commands` checks the values against the command (types, required, no unknown options; `user` must be a member) and sends `command:invoke` to the bot, only if the bot can see that channel and is connected (`bot_offline` otherwise). Bots can't run commands.
- The bot answers within 15 minutes, up to 5 times, with `POST /interactions/:id/respond`: a message in the channel (needs `messages.write`), or `ephemeral: true` to show it only to the person who ran it (not stored). Access is checked again when it answers; another bot can't answer.

```ts
await bot.setCommands([{ name: 'roll', description: 'Roll a die', options: [{ name: 'sides', description: 'Sides', type: 'integer', required: false }] }]);
bot.on('commandInvoke', (i) => i.name === 'roll' && i.reply(`🎲 ${1 + Math.floor(Math.random() * Number(i.options.sides ?? 6))}`));
```

See `packages/bot-sdk/examples/command-bot.ts`.

## Webhooks
Incoming webhooks let outside services post into one text channel. People with *Create and manage webhooks* add them in the channel's settings (at most 10 per channel). Each has its own account (a member shown with a WEBHOOK tag), which moderators can time out or ban like anyone.

Two separate secrets:

| Secret | What it is | Stored as |
|---|---|---|
| URL secret (`zzw_…`) | part of the webhook URL; whoever has the URL can post | sha256 only |
| Signing secret (`zzs_…`, optional) | GitHub "Secret": deliveries to `…/github` must carry a matching `X-Hub-Signature-256` HMAC | AES-256-GCM, key derived from `JWT_SECRET` |

Both are shown once (on create / rotate). Rotating the URL stops the old one at once. Request logs show webhook URLs as `/hooks/<id>/[secret]`.

```bash
curl -X POST "$WEBHOOK_URL" -H "Content-Type: application/json" -d '{"content":"Deploy finished ✅"}'
```

- No app header or login is needed (and none is accepted as identity). Wrong id or secret → 404; guessing is limited per IP; each webhook can post 30 times a minute, under the normal spam limits.
- Webhook posts can mention members but never `@everyone`. GitHub texts never mention anyone.
- GitHub: set the payload URL to `<webhook URL>/github`, content type `application/json`, and the signing secret as the Secret. Supported: push, issues, pull requests, releases, stars (`ping` is accepted silently).
- Deleting the webhook, its channel or its session deletes its account; its old messages stay as "Deleted user".
- Note: rotating `JWT_SECRET` makes existing signing secrets unreadable; create new ones afterwards.

## Voice
A bot with `voice.connect` gets a LiveKit token from `POST /channels/:id/voice-token`, like a person, but:

- only while **a person is in the session** (bots never keep a session or its voice alive; when the last person leaves, bots are removed from voice);
- `voice.listen` = it may subscribe in that room. LiveKit has no audio-only subscribe right, so this also covers cameras and screen shares there; grant it only to bots you'd let watch. `voice.speak` = it may publish **one microphone track** (no camera, screen or data); a server mute removes speaking;
- the token lives **2 minutes** (only for connecting) and is tied to the bot's current API token. Revoking a scope, removing or banning the bot, banning or removing its owner, rotating the token or deleting the bot removes it from voice or narrows its permission in LiveKit at once;
- when LiveKit reports the bot joined (`participant_joined`, signed webhook), and every few seconds for every bot in voice, the server checks again: an old token generation, a deleted channel or missing access removes it; a wrong permission is corrected. Removals that failed (LiveKit unreachable) are retried that way.

**Limits.** Anything a bot receives can be recorded by its owner; the server can't prevent that. Only grant `voice.listen` to bots you trust. A LiveKit outage delays removals until LiveKit is back (the periodic sync and the join check then catch up).

```ts
import { VoiceConnection } from '@zirzircord/bot-sdk/voice';

const vc = await VoiceConnection.join(bot, voiceChannelId);
const player = await vc.createPlayer(48_000, 2);
await player.play(pcm); // Int16Array, interleaved stereo
vc.on('disconnected', ({ reason }) => console.log('left voice:', reason));
```

`packages/bot-sdk/examples/music-bot.ts` plays files with ffmpeg (`!join`, `!play`, `!skip`, `!stop`, `!queue`, `!leave`), streamed (not loaded whole), one player per session, only regular files directly inside `MUSIC_DIR` (no symlinks), ffmpeg limited to pipes.
