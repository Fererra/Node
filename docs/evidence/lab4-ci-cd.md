# Lab 4 — CI/CD evidence

Spec: [`specs/04-cicd.md`](../../specs/04-cicd.md). Staging: <https://cinema-staging-vnuk.onrender.com>.
All times are UTC.

## AC-1, AC-2 — CI blocks a broken PR, a clean PR is green

### AC-1

Test PR [#6](https://github.com/Fererra/Node/pull/6), closed without merging. For each case the branch was reset to `main` and one broken commit was pushed with `--no-verify` (local hooks skipped on purpose: CI is the backstop). `check` stops at its first failing step, so each run below failed exactly at the step for that case.

| #   | Violation         | Change                                         | CI run                                                                                                                                                                           | Failed at                                                                                                                   |
| --- | ----------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 1   | formatting        | extra spaces in `src/shared/kernel/time.ts`    | [`check`](https://github.com/Fererra/Node/actions/runs/46286589733/job/141420506966)                                                                                             | `format:check`: `Code style issues found` in `time.ts`                                                                      |
| 2   | lint              | unused variable in `time.ts`                   | [`check`](https://github.com/Fererra/Node/actions/runs/46286755106/job/141421023394)                                                                                             | `lint`: `'unused' is assigned a value but never used`                                                                       |
| 3   | types             | `hasStarted(new Date())` with one argument     | [`check`](https://github.com/Fererra/Node/actions/runs/46286845018/job/141421310328)                                                                                             | `typecheck`: `TS2554: Expected 2 arguments, but got 1`                                                                      |
| 4   | module boundaries | `movies` imports a type from `bookings`        | [`check`](https://github.com/Fererra/Node/actions/runs/46288672943/job/141427032437)                                                                                             | `deps:check`: `module-graph-movies: movies.types.ts → bookings/index.ts` and 9 `no-circular` (`x 10 dependency violations`) |
| 5   | unit test         | wrong expectation in `test/unit/time.test.ts`  | [`check`](https://github.com/Fererra/Node/actions/runs/46287054349/job/141421977270)                                                                                             | `test:unit`: `expected false to be true`                                                                                    |
| 6   | coverage          | untested function in `time.ts`                 | [`check`](https://github.com/Fererra/Node/actions/runs/46287978579/job/141424869426)                                                                                             | `test:unit`: `Coverage for functions (50%) does not meet global threshold (100%) for src/shared/kernel/time.ts`             |
| 7   | integration test  | wrong status in `test/pg/rollback.pg.test.ts`  | [`check`](https://github.com/Fererra/Node/actions/runs/46288084712/job/141425196669)                                                                                             | `test:func`: `FAIL test/pg/rollback.pg.test.ts > AC-9: a failure after the seats insert`                                    |
| 8   | E2E test          | wrong status in `test/e2e/booking.e2e.test.ts` | [`check`](https://github.com/Fererra/Node/actions/runs/46288268735/job/141425766111)                                                                                             | `test:e2e`: `expected 201 to be 200`                                                                                        |
| 9   | Docker build      | `COPY migrationz ./migrations` in `Dockerfile` | [`check`](https://github.com/Fererra/Node/actions/runs/46287423354/job/141423205383) ✅, [`image`](https://github.com/Fererra/Node/actions/runs/46287423354/job/141423683964) ❌ | `image` -> "Build the image": `"/migrationz": not found`                                                                    |
| 10  | commit message    | empty commit `update stuff`                    | [`check`](https://github.com/Fererra/Node/actions/runs/46287655530/job/141423859800)                                                                                             | commitlint: `subject may not be empty`, `type may not be empty`                                                             |

`check` and `image` are required status checks (AC-11), so each of these PRs was blocked from merging.

Some cases had to be redone:

- The first attempts at 4 and 6 weren't formatted by Prettier, so they stopped at `format:check` before reaching `deps:check` and the coverage threshold.
- The first attempts at 7 and 8 were pushed before the previous run had finished, and `cancel-in-progress` cancelled them during `test:func`.
- The second attempt at 4 was committed on top of case 10 instead of `main`, so it stopped at commitlint. The third attempt, on `main`, reached `deps:check`.

### AC-2

Lab PRs, each green and merged: [#5](https://github.com/Fererra/Node/pull/5) (infrastructure), [#7](https://github.com/Fererra/Node/pull/7) (demo schema and index migrations), [#8](https://github.com/Fererra/Node/pull/8) (backfill).

PR #5, [CI run](https://github.com/Fererra/Node/actions/runs/46282120063):

| Job                                                                                   | Result                                                                            |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| [`check`](https://github.com/Fererra/Node/actions/runs/46282120063/job/141406428424)  | ✅ `make test` and commitlint on every PR commit (`found 0 problems, 0 warnings`) |
| [`image`](https://github.com/Fererra/Node/actions/runs/46282120063/job/141407078699)  | ✅ `/ready: 200, /version: ff7a541` (the PR's merge commit); no push on a PR      |
| [`deploy`](https://github.com/Fererra/Node/actions/runs/46282120063/job/141407476239) | skipped (runs only on `main`)                                                     |

## AC-3 — after a merge, CI pushes the image and the deploy job sees `/version` = SHA

### First deploy: PR #5 -> `main` at `4c38187` (2026-11-29)

[CI run](https://github.com/Fererra/Node/actions/runs/46282891221), three attempts (ADR-0006):

| Attempt | Job                                                                                   | Result                                                                                                                                           |
| ------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1       | [`check`](https://github.com/Fererra/Node/actions/runs/46282891221/job/141408860969)  | ✅                                                                                                                                               |
| 1       | [`image`](https://github.com/Fererra/Node/actions/runs/46282891221/job/141409433295)  | ❌ image checked (`/ready: 200, /version: 4c38187`), layers pushed, then `error from registry: denied` on the first push of the new GHCR package |
| 1       | [`deploy`](https://github.com/Fererra/Node/actions/runs/46282891221/job/141409842602) | skipped (`image` failed)                                                                                                                         |
| 2       | [`image`](https://github.com/Fererra/Node/actions/runs/46282891221/job/141416023299)  | ✅ pushed `ghcr.io/fererra/node:4c38187` after the package was public and linked to the repository                                               |
| 2       | [`deploy`](https://github.com/Fererra/Node/actions/runs/46282891221/job/141416422956) | ❌ `the RENDER_DEPLOY_HOOK_URL secret is not set` (expected: Render was not set up yet)                                                          |
| 3       | [`deploy`](https://github.com/Fererra/Node/actions/runs/46282891221/job/141417797640) | ✅ `16:44:53 …/version: 4c38187` (the same image was already running, deployed from the Dashboard)                                               |

What went wrong and how it was fixed:

1. 16:17 — first push to GHCR: `denied`. The package was created, but the tag wasn't pushed.
2. 16:29 — the Render service was created from the package's untagged digest `ghcr.io/fererra/node@sha256:6c6f2b12…`. Render events: `image_pull_failed` ("Unable to pull image for reference: sha256:6c6f2b12…"), `deploy_ended` `failed`. Nothing was serving yet, so nothing broke.
3. After the package was public and linked to `Fererra/Node` (Actions access), "Re-run failed jobs" pushed the tag `4c38187`.
4. 16:40 — the service image was changed to `ghcr.io/fererra/node:4c38187`; the deploy `dep-dc65b4p7…` succeeded at 16:41:15.

Lesson: the service must point to a tag (`:<sha>`), not to a digest, so that the deploy hook's `imgURL` (same name, another tag) is accepted.

### A new SHA through the hook: PR #8 -> `main` at `804d150` (2026-11-30)

[CI run](https://github.com/Fererra/Node/actions/runs/46468178075): [`check`](https://github.com/Fererra/Node/actions/runs/46468178075/job/142022532065) ✅, [`image`](https://github.com/Fererra/Node/actions/runs/46468178075/job/142023454345) ✅, [`deploy`](https://github.com/Fererra/Node/actions/runs/46468178075/job/142024387641) ✅:

```
deploying ghcr.io/fererra/node:804d150
{"deploy":{"id":"dep-dc6qo7rl550s73b700tg"}}
17:02:45 https://cinema-staging-vnuk.onrender.com/version: 8b213a4
17:03:01 https://cinema-staging-vnuk.onrender.com/version: 804d150
```

The old release answered until the new one was ready, then `/version` switched to the new SHA.

## AC-4 — schema step before the server listens, data and index steps after it

Render app log, deploy `dep-dc65b4p7lnhs73e2e1q0` (2026-11-29, first successful start on an empty database):

```
16:40:54  ==> Starting service...
16:41:09  {"level":30,"limitMs":60000,"msg":"schema migrations: waiting for the lock"}
16:41:09  {"level":30,"msg":"schema migrations: lock taken, applying"}
16:41:10  {"level":30,"applied":2,"msg":"schema migrations applied"}
16:41:11  {"level":30,"databaseTime":"2026-11-29T16:41:11.777Z","msg":"database is available"}
16:41:11  {"level":30,"msg":"Server listening at http://10.24.98.16:10000"}
16:41:11  {"level":30,"applied":0,"msg":"data migrations done"}
16:41:11  {"level":30,"applied":0,"msg":"index migrations done"}
16:41:15  ==> Your service is live 🎉
```

- The two schema migrations of Labs 2–3 were applied before `listen`.
- Data and index migrations ran after `listen`, in the background; there were none yet in PR 1 (`applied: 0`).
- No `/ready` requests in the log: health checks are not logged.
- No seed on start.

The same order holds for every later start below (PR 2: schema `1` -> listen -> index `1`; PR 3: schema `0` -> listen -> data `1`).

## AC-5, AC-6, AC-9 — demo migrations, a failed deploy, no downtime

### Before PR 2: bookings cancelled by the old release (2026-11-29)

Release `4c38187` (no `cancelled_at` column). Three bookings created and cancelled through the staging API as Alice:

```
id                                   status    createdAt
95bbe1ff-4be2-4556-ac97-03a1f2c3eb43 CANCELLED 2026-11-29 17:23:25 UTC
501968ce-86c0-4504-9c00-9703f4ccff37 CANCELLED 2026-11-29 17:23:25 UTC
46c6bb20-2f86-4deb-8265-01e6cdade646 CANCELLED 2026-11-29 17:23:23 UTC
```

Columns of `booking` on staging at that point: `id, user_id, showtime_id, status, created_at`.

### AC-6: the deploy of PR 2 hits `lock_timeout` and fails, the old release keeps serving (2026-11-30)

Setup, before merging [#7](https://github.com/Fererra/Node/pull/7):

- A loop on my machine requested `/version` and `GET /me/bookings` (as Bob) every 2 seconds and wrote [`lab4-ac6-curl.log`](lab4-ac6-curl.log).
- A transaction from my machine held a lock on `booking`:

```sql
SET idle_in_transaction_session_timeout = 0;
BEGIN;
SELECT 1 FROM booking LIMIT 1;
```

On the database side (`pg_locks` joined with `pg_stat_activity`): `pid 90889`, `idle in transaction`, `AccessShareLock` on `booking`, granted, transaction since 16:20:45.

Merge of #7 -> `main` at `8b213a4`, [CI run](https://github.com/Fererra/Node/actions/runs/46460992406): [`check`](https://github.com/Fererra/Node/actions/runs/46460992406/job/141996858893) ✅, [`image`](https://github.com/Fererra/Node/actions/runs/46460992406/job/141997912318) ✅ (pushed `8b213a4`).

**First attempt** — [`deploy`](https://github.com/Fererra/Node/actions/runs/46460992406/job/141998678312) ❌. Render, deploy `dep-dc6q6gei0phs73fnietg`:

```
16:24:33  deploy_started
16:24:51  {"limitMs":60000,"msg":"schema migrations: waiting for the lock"}
16:24:51  {"msg":"schema migrations: lock taken, applying"}
16:24:56  {"level":60,"err":{"message":"Failed query: ALTER TABLE \"booking\" ADD COLUMN \"cancelled_at\" timestamp with time zone; … canceling statement due to lock timeout"},"msg":"schema migrations failed"}
16:24:58  ==> Exited with status 1
16:24:58  deploy_ended failed (nonZeroExit: 1)
```

- The `ALTER` waited exactly 5 seconds (`lock_timeout`), the process exited, and Render failed the deploy on the first attempt, with no restart loop.
- The old instance kept answering `/version` with `200` (16:24:48, 16:25:03).
- At 16:25:15 Render replaced it with a fresh instance of the old release: schema `applied: 0`, data `0`, index `0`. Its schema step had nothing to apply, so it didn't touch `booking` and wasn't blocked by the lock. No request failed during the switch.

The deploy job polled `/version` for 15 minutes and failed:

```
16:39:18 https://cinema-staging-vnuk.onrender.com/version: 4c38187
##[error]staging did not report 8b213a4 within 15 minutes
```

**Second attempt** ("Re-run failed jobs", lock still held), deploy `dep-dc6qec49v7es73ernang`, this time with the request loop running:

```
16:41:20     deploy_started
16:41:37.69  new instance: schema migrations: lock taken, applying
16:41:38     loop: version=4c38187 bookings ok 4098ms      ← reads of booking wait behind the queued ALTER
16:41:42.78  old instance: GET /me/bookings 200, responseTime 3879 ms
16:41:42.79  new instance: schema migrations failed … canceling statement due to lock timeout
16:41:44     loop: version=4c38187 bookings ok 546ms
16:41:44.45  deploy_ended failed (nonZeroExit: 1)
16:41:46+    loop: version=4c38187 bookings ok ~220ms
```

From [`lab4-ac6-curl.log`](lab4-ac6-curl.log):

```
16:41:31 version=4c38187 bookings ok 246ms
16:41:33 version=4c38187 bookings ok 238ms
16:41:35 version=4c38187 bookings ok 210ms
16:41:38 version=4c38187 bookings ok 4098ms
16:41:44 version=4c38187 bookings ok 546ms
16:41:46 version=4c38187 bookings ok 292ms
16:41:49 version=4c38187 bookings ok 221ms
```

While the migration waited, one request was slower (up to the 5-second `lock_timeout`), but every request returned `200` from the old release. That stall is the cost `lock_timeout` bounds.

### AC-9: after the lock is released, the deploy succeeds without downtime

`ROLLBACK;` in the held transaction; the waiting run was cancelled and its failed jobs re-run: [`deploy`](https://github.com/Fererra/Node/actions/runs/46460992406/job/142012528573) ✅, deploy `dep-dc6qfvjrjlhs73ecpc20`:

```
16:44:47  deploy_started
16:45:05  schema migrations: waiting for the lock / lock taken, applying
16:45:05  schema migrations applied   (applied: 1)   ← cancelled_at
16:45:07  Server listening at http://10.29.154.125:10000
16:45:07  data migrations done        (applied: 0)
16:45:07  index migrations done       (applied: 1)   ← booking_showtime_id_idx, in the background
16:45:11  deploy_ended succeeded
```

The request loop during the switch — the old release until the new one was ready, no error:

```
16:45:05 version=4c38187 bookings ok 238ms
16:45:07 version=4c38187 bookings ok 256ms
16:45:09 version=4c38187 bookings ok 224ms
16:45:11 version=8b213a4 bookings ok 242ms
16:45:14 version=8b213a4 bookings ok 222ms
```

The old release kept working on the migrated database (with the new nullable column) until the switch.

Index on staging after PR 2:

```
index                    indisvalid  indisready  definition
booking_showtime_id_idx  true        true        CREATE INDEX booking_showtime_id_idx ON public.booking USING btree (showtime_id)
```

`drizzle.index_migrations`: `0000_booking_showtime_id_idx`, applied 16:45:07.636.

### AC-5: the backfill (PR #8) and a second start

After PR 2, one more booking was created and cancelled by the new release, so it has its own `cancelled_at`; the three old ones still had `NULL`:

```
id                                    created_at               cancelled_at
46c6bb20-2f86-4deb-8265-01e6cdade646  2026-11-29 17:23:23.756  NULL
501968ce-86c0-4504-9c00-9703f4ccff37  2026-11-29 17:23:25.244  NULL
95bbe1ff-4be2-4556-ac97-03a1f2c3eb43  2026-11-29 17:23:25.626  NULL
e3b537db-b2b9-4bfb-bcd5-e17e988c87fc  2026-11-30 16:46:03.528  2026-11-30 16:46:14.470
```

Merge of [#8](https://github.com/Fererra/Node/pull/8) -> `main` at `804d150` (AC-3 above). Render log of the new release:

```
17:02:39  schema migrations applied   (applied: 0)
17:02:41  Server listening at http://10.24.154.226:10000
17:02:42  data migrations done        (applied: 1)   ← the backfill
17:02:42  index migrations done       (applied: 0)
```

After the backfill:

```
id                                    created_at               cancelled_at             = created_at
46c6bb20-2f86-4deb-8265-01e6cdade646  2026-11-29 17:23:23.756  2026-11-29 17:23:23.756  true
501968ce-86c0-4504-9c00-9703f4ccff37  2026-11-29 17:23:25.244  2026-11-29 17:23:25.244  true
95bbe1ff-4be2-4556-ac97-03a1f2c3eb43  2026-11-29 17:23:25.626  2026-11-29 17:23:25.626  true
e3b537db-b2b9-4bfb-bcd5-e17e988c87fc  2026-11-30 16:46:03.528  2026-11-30 16:46:14.470  false (own time kept)
```

`drizzle.data_migrations`: `0000_backfill_booking_cancelled_at`, applied 17:02:42.074.

Second start: Render "Restart service" (`server_restarted` at 17:04:13):

```
17:04:28  schema migrations applied   (applied: 0)
17:04:31  Server listening at http://10.24.50.193:10000
17:04:31  data migrations done        (applied: 0)
17:04:31  index migrations done       (applied: 0)
```

Nothing changed in the database: one row in each data and index journal, three schema migrations, the same `cancelled_at` values.

## AC-7 — seed never runs on start and refuses without `--yes`

- On start: no seed lines in any start log above.
- Seed of staging from my machine, URL set for this one command only:

```
> $env:DATABASE_URL = "postgresql://cinema:…@dpg-dc653hkipgvc73br3fgg-a.frankfurt-postgres.render.com/cinema_jdjs?sslmode=require"
> npm run db:seed -- --yes
db:seed: target host dpg-dc653hkipgvc73br3fgg-a.frankfurt-postgres.render.com:5432, database cinema_jdjs
db:seed: done
> Remove-Item Env:DATABASE_URL

> curl.exe https://cinema-staging-vnuk.onrender.com/movies
[{"id":"20000000-0000-4000-8000-000000000001","title":"Blue Harbor",…},{"id":"…02","title":"Night Garden",…},{"id":"…03","title":"Orbit Nine",…},{"id":"…04","title":"Quiet Field",…}]
```

The external URL needs TLS: without `sslmode` the first try failed with `ECONNRESET`. `pg` treats `sslmode=require` as `verify-full` and warns about it; `?sslmode=verify-full` says the same explicitly.

- Without `--yes` (local database):

```
> npm run db:seed
db:seed: target host localhost:55432, database cinema
db:seed: refusing to run without --yes: it replaces all data in that database (npm run db:seed -- --yes)
```

It prints the target before refusing, so a wrong `DATABASE_URL` is visible before any data is touched.

## AC-8 — no staging database URL and no SSH in CI

Review of [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml):

- The only database URL is the local one from `.env.example` (`check` via `make test`, `image` via `grep '^DATABASE_URL=' .env.example`).
- `deploy` uses only `secrets.RENDER_DEPLOY_HOOK_URL` (an HTTPS call with `curl`) and the public `vars.STAGING_URL`.
- No `ssh`, no SSH actions, no keys.
- The staging `DATABASE_URL` is set only in Render's environment for `cinema-staging`.

## AC-10, AC-12 — migration runners

Integration tests on temporary databases, `check` job of PR #5 ([log](https://github.com/Fererra/Node/actions/runs/46282120063/job/141406428424)):

```
✓ test/pg/migrations.pg.test.ts (8 tests) 6676ms
✓ test/pg/ready.pg.test.ts (1 test) 406ms
```

PR #7 added `demo-migrations.pg.test.ts` and `cancelled-at.pg.test.ts`; PR #8 added `backfill.pg.test.ts` (batch size 2 -> batches `[2, 2, 1, 0]`, a rerun applies nothing).

Two starts at once also happened on staging, during the deploy of PR #8:

```
17:02:39.85  instance …-lrx47: schema migrations: lock taken, applying
17:02:39.86  instance …-lrx47: schema migrations applied (applied: 0)
17:02:41.11  instance …-bgll9: schema migrations: waiting for the lock
17:02:41.12  instance …-bgll9: schema migrations: lock taken, applying
17:02:41.21  instance …-bgll9: schema migrations applied (applied: 0)
17:02:42.08  instance …-lrx47: data migrations done (applied: 1)
17:02:43.44  instance …-bgll9: data migrations done (applied: 0)
```

The schema step ran one instance at a time, and the backfill ran once.

## AC-11 — ruleset on `main`

`gh api repos/Fererra/Node/rulesets/25786805`, after adding `image`:

```json
{
  "target": "branch",
  "enforcement": "active",
  "conditions": {
    "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] }
  },
  "bypass_actors": [],
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "pull_request",
      "parameters": {
        "allowed_merge_methods": ["merge"],
        "required_approving_review_count": 0
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "required_status_checks": [
          { "context": "check", "integration_id": 15368 },
          { "context": "image", "integration_id": 15368 }
        ],
        "strict_required_status_checks_policy": false
      }
    }
  ]
}
```

(`integration_id` 15368 is GitHub Actions.)

## Staging resources

| Resource                     | Details                                                                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Web service `cinema-staging` | Render, Frankfurt, Free; image `ghcr.io/fererra/node:<sha>`; health check `/ready`; <https://cinema-staging-vnuk.onrender.com> |
| Database `cinema-staging-db` | Render Postgres 18, Frankfurt, Free; created 2026-11-29, expires 2026-12-29                                                    |
| Image                        | `ghcr.io/fererra/node`, public, linked to `Fererra/Node`                                                                       |
