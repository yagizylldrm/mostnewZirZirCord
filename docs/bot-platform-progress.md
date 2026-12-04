# Bot platform: progress log

Working log for the bot integration (Faz 0–6). Keep it current at the end of every phase so work can resume from here after an interruption.

**Rules that apply to every phase**
- One branch and one PR per phase, cut from current `main`.
- Checks before merge: typecheck, tests, build, a Codex review (at most two rounds, plus a short verification of the final commit), and green CI.
- Merge with `gh pr merge --admin --match-head-commit <reviewed sha>`. The user explicitly allowed `--admin` for PRs that meet the merge criteria: no open P0/P1, tests pass, CI green, the reviewed commit is the merged commit, no secrets, nothing out of scope.
- **Never do any of these:** production deploys (API, Vercel); changes to Supabase, Oracle, CachyOS or LiveKit production; changes to production `.env`; npm publishing; release tags; reading production secrets.
- Tests only use local isolated services: the `*_test` Postgres database and Redis database 15 (see README, "server tests").

## Status

| Phase | State | Branch / PR | Merge commit |
|---|---|---|---|
| 0A Login, socket, moderation security | merged | `fix/security-0a` / #22 | `c14a04c` |
| Test isolation (follow-up of 0A) | merged | `fix/test-isolation` / #23 | `e464b53` |
| 0C CI, gitleaks, Actions pinning | in progress | `ci/security-0c` | |
| 0B Refresh token families, revocation, account security | pending | | |
| 0D Deploy config safety, bot auth base | pending | | |
| 1 Bot core | pending | | |
| 2 Gateway, REST, SDK | pending | | |
| 3 Voice bots | pending | | |
| 4 Slash commands | pending | | |
| 5 Webhooks | pending | | |
| 6 Bot ecosystem | pending | | |

## Phase notes

### 0A (#22, merged `c14a04c`)
- **Contents:**
  - Login limits as reservations: per (email, IP) 10, per email 50, fixed 15-minute windows; known devices skip the email ceiling.
  - Argon2 limited to 2 active, 32 waiting, 10 s maximum wait.
  - Known devices stored in a ZSET (90 days per device, max 50).
  - Atomic session leave, including `ifIdle` for grace expiry and recovery.
  - Socket session-id validation.
  - Moderation hierarchy for message deletion and ban lifts; rank checks fail closed; ban-lift race returns 409.
- **Tests:** server 77/77 (three runs), shared 66/66.
- **Review:** reviewed independently by the user (two rounds).
- **Migration / environment:** none. New Redis keys: `loginfail:<email>:<ip>`, `kdev:<userId>`.
- **For Faz 0B:** password change and "log out other devices" must clear `kdev:` except for the current device.

### Test isolation (#23, merged `e464b53`)
- **Contents:**
  - Every run wipes and migrates its own `<dev db>_test` database and Redis database 15. The setup refuses non-local hosts, non-`_test` names, and the app's own Redis database (it asks ioredis for the effective target).
  - One global run lock that fails closed.
  - Socket error logs include the event name and Prisma error code.
  - LiveKit RoomService timeout set to 5 s.
- **Tests:** server 86/86.
- **Codex:** two rounds plus verification. Fixed P0×2 and P1×4, all about local dev data safety (Redis index parsing, collision checks, lock races). Final verdict MERGE-OK.

### 0C (in progress)
- **Contents:**
  - `ci.yml`:
    - checks: typecheck, tests against the compose services, build, `npm audit` as a warning only;
    - mobile typecheck;
    - gitleaks over the full history.
  - `.gitleaks.toml`: the default rules plus `zzb_` and `zzw_` rules.
  - `.gitleaksignore`: one known false positive (`storage.ts`, `'WHEN_REQUIRED'`).
  - Third-party actions pinned to commit SHAs. `rust-toolchain` now takes an explicit `toolchain: stable`.
  - CI `permissions: contents: read` and `persist-credentials: false`.
- **Note:** making CI a required status check is a repository setting. It is left to the user and was not changed.

## Follow-ups (not blocking)
- Required status checks on `main` (repository setting, the user's call).
- ESLint (separate PR).
- Pin the LiveKit server image before Faz 3. The production version must not be changed without approval.
- Features that stay on `feat/security-patches`, each as its own PR later: Prisma 7, 2FA, password reset, message search, read sync.
