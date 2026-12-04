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
| `voice.listen` | Hear others in voice |
| `voice.speak` | Publish audio |
| `moderation` | Moderation actions its role allows |

A bot's effective scopes in a session are the scopes its owner requested **and** the session granted. Role permissions still apply.

## Adding a bot to a session
- The session must turn on **Allow bots** (Session settings → Bots). It is off by default.
- The bot's owner must be a member. The bot joins with the session's invite code:

```bash
curl -X POST "$API/sessions/join" \
  -H "Authorization: Bot $BOT_TOKEN" -H "X-ZirZir-Client: bot/1.0" \
  -H "Content-Type: application/json" -d '{"code":"ABCD1234"}'
```

- With **Require approval** on (the default), the bot waits as `PENDING` until someone with the *Manage bots* permission approves it and grants scopes.

## REST
All requests send `Authorization: Bot <token>` and `X-ZirZir-Client: bot/<version>`. Only routes open to bots answer; others return 403 `bot_forbidden`.

- `GET /bots/@me` — the bot's own profile and scopes.
- `GET /channels/:id/messages` — needs `messages.read`.
- `POST /channels/:id/messages` — needs `messages.write`.

Real-time events, the SDK and voice come in later phases (see `docs/bot-platform-progress.md`).
