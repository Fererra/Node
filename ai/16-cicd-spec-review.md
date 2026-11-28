# 16 — CI/CD spec review (Lab 4)

## Prompt

> Read specs/04-cicd.md, adr/0006-staging-platform-and-deploy.md, adr/0007-zero-downtime-migrations.md, docs/architecture.md (especially "Migrations"), docs/api.md (system endpoints), standards/ and the current CI workflow, Dockerfile if any, package.json and src/shared/db/. This is the spec for Lab 4: CI that blocks merges and CD to a Render staging environment. The course limits: the CI runner gets no access to the staging or prod database; migrations run on container start, the same way on staging and prod; no SSH from GitHub Actions; schema migrations and data updates are separate steps, seed is separate, index creation is a separate step; blue-green. Find contradictions between these files and with these limits, unclear or unverifiable requirements, things that can't work as written with Render, Drizzle or GitHub Actions, and ACs that don't cover an FR/NFR. Ask me questions. Do not write code or change any files.

## Answer

I read everything you listed, plus `src/app/app.ts`, `src/app/config.ts`, `src/app/main.ts`, `scripts/start.mjs`, `scripts/test-all.mjs`, `drizzle/`, `drizzle.config.ts` and the schema files. I didn't change anything.

Some facts about the repo today: there is no Dockerfile, no `/ready` route, and no `migrations/` folder. `HOST` defaults to `127.0.0.1`. `ci.yml` has only the `check` job, no `permissions` block, and checks out with the default shallow clone.

### A. Things that can't work as written

**A1. One advisory lock (NFR-5) plus migrations that run in the background.** Suppose instance A holds the lock while it builds an index after `/ready`, which may take up to an hour. The new instance B can't take the lock for its schema migrations. It never becomes ready, and Render fails the deploy. The same happens if Render restarts A, or if A wakes from sleep during a deploy. As written, "only one instance at a time" and "startup time doesn't depend on index builds" (ADR-0007) contradict each other.

**A2. The demo data migration can't show anything.** The seed emails are already lower case (`src/app/seed.ts:197-198`), so the migration changes nothing. The order is also wrong. On a new staging database the image migrates first, while the database is empty, and the data migration is recorded as done. Then you run `db:seed` by hand, which TRUNCATEs and inserts, and the migration never runs again. AC-5 ("runs once") can't tell "did the work" apart from "did nothing". There is also a correctness problem. `users.email` is `UNIQUE`, so `Alice@x` and `alice@x` would collide. That batch would fail on every start, forever. No code lower-cases emails on write.

**A3. Drizzle's migrator doesn't fit two of the three kinds.**

- It runs all pending migrations of a folder in one transaction. ADR-0007 says "each migration in a transaction", which is wrong.
- Batched data migrations inside one transaction lose the point of batching. Data migrations need their own runner, so the ADR's cons should name two custom runners, not one.
- There is no hook for `lock_timeout` inside Drizzle's transaction. It has to come from the connection, for example `options=-c lock_timeout=…`, or from a dedicated client.
- If `index('…').on(t.showtimeId)` is added to `schema/bookings.ts`, `drizzle-kit generate` writes a plain, non-concurrent `CREATE INDEX` into the schema folder. If it isn't added, the Drizzle schema and its snapshot disagree with the database and with `architecture.md`.

**A4. `/ready` returning 503 because "schema migrations are not applied yet" (api.md) can't happen.** FR-5 runs schema migrations before the server listens. During that time Render gets connection refused, not a 503.

**A5. AC-6 can't be produced through the normal path.** A broken schema migration would fail `make test`, because integration and E2E tests run the migrations, so it never reaches `main`. You need some other way to make `/ready` never return 200.

**A6. Render-specific gaps.**

- The app listens on `127.0.0.1` (`config.ts:23`). Render needs `0.0.0.0` and its `PORT`. Neither is in the spec or ADR.
- GHCR packages are private by default. Render then needs a registry credential, which is a GitHub PAT stored in Render. Otherwise the package must be public. Neither the spec nor the ADR says which.
- Pushing to GHCR needs `permissions: packages: write`. Commitlint over "base to head" needs `fetch-depth: 0`.
- The deploy hook returns as soon as the deploy is queued. CI is green even if the deploy fails, so FR-4 has no automated check.
- Please confirm in Render's docs that zero-downtime deploys with health checks apply to free instances. I believe they do, but the whole of FR-7 rests on it.

### B. Contradictions

**B1. "The tested image" (Goal; ADR-0006: "what passed `make test` is exactly what runs").** Tests run on the source. The image is built after them and is never run in CI.

**B2. NFR-1 says `DATABASE_URL` exists only in Render's environment, but FR-6 has you seeding staging from your machine.** That puts the external URL on your machine. Seed TRUNCATEs every table, and ADR-0007's driver "seed never reaches prod by accident" has no mechanism behind it.

**B3. AC-9 checks "the demo schema change is additive", but Lab 4 has no demo schema change.** The demos are one index migration and one data migration.

**B4. NFR-6 ("a migration that succeeds on staging succeeds on prod") can't be verified, and prod isn't deployed.** Data size and lock contention differ. ADR-0007 already softens it to "is expected to".

**B5. FR-1's list of `make test` steps leaves out the coverage thresholds that `checks.md` includes.**

**B6. `architecture.md`: "own journal, so applied migrations of one kind never block another".** Journals don't block anything. What blocks is the lock (see A1).

### C. Unclear or unverifiable

- "Startup time limit" and `lock_timeout` have no values. It's also unclear what happens when either is hit: exit (Render restarts the container and you get the loop ADR-0007 wants to avoid) or stay up with `/ready` 503.
- What the process does when schema migrations fail.
- Where the start sequence lives: `main.ts`, `start.mjs`, or the Docker entrypoint. Also whether it's skipped for `STORAGE=memory` (the smoke test starts without `DATABASE_URL`) and in `buildApp` tests.
- Short or full SHA. `checks.md` uses `--short=7`, while `github.sha` is 40 characters. The tag and `/version` must match.
- Two quick pushes to `main` can deploy an older SHA after a newer one. No `concurrency` setting is mentioned.
- The format of data migrations (SQL or TS). If TS, how it is built, and whether the image copies `migrations/`.
- Whether `/ready` queries the database on every call. Render keeps health-checking after the deploy, so a database blip can make Render restart the instance. Health-check requests will also fill the logs you need for AC-4.
- Branch protection on a private repo needs a paid plan. Is the repo public?

### D. Gaps in the ACs

| Requirement | Not covered                                                                                                                        |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| FR-2        | no admin bypass, no force push, merge commits only: no check of the settings                                                       |
| FR-1 / AC-1 | module boundaries, coverage drop and a failing E2E aren't listed as red cases; nothing shows that `check` runs on a push to `main` |
| FR-5        | "recorded separately" (three journals); `/ready` = 503 before it is ready                                                          |
| NFR-3       | nothing shows the old release working against the new schema                                                                       |
| NFR-4       | `lock_timeout`, the startup limit, batching and rebuilding an invalid index                                                        |
| NFR-6       | no AC at all                                                                                                                       |
| AC-10       | the test database is migrated once in global setup, so two parallel runs against it are both no-ops and prove nothing              |
| AC-1        | after the bad commit message, the PR stays red until the branch history is rewritten (force push on the PR branch)                 |

### Questions

1. **Lock (A1):** should there be one lock per kind, or a blocking lock for schema and a try-lock for the background kinds (skip if taken)?
2. **Demo data migration (A2):** should it be changed (for example, seed mixed-case emails or use a migration that does visible work), or should seed run before it on staging? What should happen on a duplicate after lower-casing?
3. **Limits:** what are the values for `lock_timeout` and the startup limit, and should the app exit or stay up with 503 when they are hit or when a migration fails?
4. **`/ready` (A4):** should the server listen first, with `/ready` returning 503 during schema migrations, or should the 503 "not applied" case be removed from api.md?
5. **AC-6 failure:** how should you cause it? Options: hold a lock on the staging database from your machine (this also demos `lock_timeout`), set a bad environment variable in Render, or call the hook by hand with a special image.
6. **Index in the Drizzle schema (A3):** should it be declared in `schema/bookings.ts`, and if so, how do you stop `drizzle-kit` from writing it into the schema folder?
7. **GHCR:** public package, or private with a credential in Render? Is the repo public?
8. **Tested image (B1):** should CI start the built image against the CI's Compose Postgres and check `/ready` and `/version`, or should the "tested image" wording be relaxed?
9. **Deploy check:** should the `deploy` job poll the public `/version` until it matches the SHA? That needs no secret and no database access.
10. **Seed guard (B2):** should `db:seed` refuse to run unless you pass an explicit flag, and should NFR-1 be reworded to "not in CI"?
11. **SHA and concurrency:** short or full SHA? Should there be `concurrency: deploy` with in-progress runs cancelled?
12. **AC-9 / NFR-3:** add a real additive schema change, such as a nullable column, or reword AC-9?

---

## Prompt 2

> My answers:
>
> 1 (A1): One lock per kind. Schema: blocking pg_advisory_lock within the startup limit. Data and indexes: pg_try_advisory_lock, skip when held. A long index build no longer blocks a new instance's schema step.
> 2, 12 (A2, B3): New demo migrations, one of each kind and related: schema adds the nullable column booking.cancelled_at (a real expand change for AC-9); data fills it for already cancelled bookings in batches (WHERE status = 'CANCELLED' AND cancelled_at IS NULL, so a rerun does nothing); index creates booking(showtime_id) concurrently. Cancelling writes cancelled_at from then on; the API doesn't show it. The email lower-casing is dropped.
> 3: lock_timeout = 5s for the schema step, 60-second limit for it. Schema failure or timeout -> the process exits, the deploy fails, the old version serves. Background failures -> logged, server keeps running, retried on the next start.
> 4 (A4): Schema step first, then listen. The "503 because schema migrations are not applied" case is removed from api.md; /ready is 503 only when the database is unreachable.
> 5: Two PRs: infrastructure first (merged -> staging live), then the demo migrations. Before merging PR 2, I hold LOCK TABLE booking IN ACCESS EXCLUSIVE MODE from my machine: the schema step hits lock_timeout, exits, the deploy fails, staging /version shows the old SHA; after releasing the lock, a redeploy succeeds.
> 6 (A3): The index is not declared in the Drizzle schema; architecture.md says index migrations are not managed by drizzle-kit (generate compares with its snapshot, so it won't drop it). Data and indexes get their own runners; lock_timeout is set on the schema runner's connection. ADR-0007 corrected: Drizzle applies all pending migrations of a folder in one transaction.
> 7: The repository is public, so the GHCR package is public; no credential in Render. permissions: packages: write; fetch-depth: 0 for commitlint.
> 8 (B1): CI starts the built image against Compose Postgres, checks /ready = 200 and /version = SHA, and only then pushes it.
> 9: The deploy job polls the public /version until it shows the SHA (up to 15 minutes); no secret, no database access.
> 10 (B2): db:seed refuses without --yes and prints the target host and database. NFR-1 reworded: no CI job has a database URL; the staging URL is used outside Render only from my machine, for seed.
> 11: Short SHA (7), also the image tag. concurrency: deploy-staging, cancel-in-progress: false.
> B4: NFR-6 now says "expected to succeed on prod".
> B5 was cut off in my copy; please repeat it.
>
> Files updated locally, not committed: specs/04-cicd.md, adr/0006, adr/0007, docs/architecture.md, docs/api.md, standards/checks.md. Re-read the diff and check it against my answers and the course limits. Anything unresolved or contradictory? Do not change any files.

## Answer 2

The diff follows your answers on almost every point. Checking it against the code and the course limits, I found 6 new problems, 7 items still open from the first round, and Prettier failing on 3 of the files. I didn't change anything.

**B5, repeated:** FR-1 lists what `make test` runs: format, lint, types, module boundaries, unit, in-memory, integration and E2E tests, build. It leaves out the coverage thresholds, which `standards/checks.md` includes in the CI column. The diff doesn't touch FR-1, so this is still open.

### Matches your answers

Answers 1, 2/12, 3, 4, 6, 7, 8, 9, 10, 11 and B4 are all in the diff and agree across the spec, both ADRs, `architecture.md`, `api.md` and `checks.md`. None of the course limits are broken: the runner never gets a staging URL, there is no SSH, migrations run on start, the three kinds and seed are separate steps, and Render's health check gates traffic.

### New problems

**N1. `lock_timeout = 5s` also cuts short the wait for the schema advisory lock.** `pg_advisory_lock` waits like any other lock, so `lock_timeout` applies to it. The advisory lock is per connection, so it must be held on the connection the migrator uses. If `lock_timeout` is set on that connection, the schema step waits 5 seconds for another instance, not "within the startup limit" (60 s) as ADR-0007, NFR-5 and `architecture.md` say. Two fixes:

- take the lock first, then `SET lock_timeout`;
- or retry `pg_try_advisory_lock` until the 60 seconds run out.

**N2. The data backfill has no value to fill in, and it can miss rows.**

- Nothing records when old bookings were cancelled: there is no `updated_at`. The docs don't say what to write. Possible choices are `created_at`, `now()`, or a fixed marker.
- `now()` would break the rule "times come from `Clock`, not from the database" (`architecture.md:128`).
- During a deploy the old release still cancels bookings and doesn't write `cancelled_at`. If the backfill already ran and was recorded in its journal, those rows stay NULL for good. Either run the data migration on every start (it's idempotent), or accept and document the gap.

**N3. AC-6 with `LOCK TABLE booking IN ACCESS EXCLUSIVE MODE` stops the old release from working.** Every read and write of `booking` hangs while you hold it. `/version` still answers because it doesn't touch the database, but "the old version keeps serving" is only true for `/version`. A weaker lock is enough:

- `ALTER TABLE … ADD COLUMN` needs ACCESS EXCLUSIVE, so any open lock on the table blocks it.
- `BEGIN; SELECT 1 FROM booking LIMIT 1;` held open is enough to make the ALTER hit `lock_timeout`, and the old release can keep reading and writing.
- The ALTER waiting in the queue still stalls other `booking` queries for up to 5 s. That stall is exactly what `lock_timeout` is meant to limit.

**N4. The `image` job can't run as written.**

- It runs on a fresh runner, so the Compose Postgres from `check` is gone and has to be started again. The docs don't say which database the image migrates.
- Inside the container, `localhost:55432` is the container itself. The job needs `--network host` or `--add-host=host.docker.internal:host-gateway`.
- The app listens on `127.0.0.1` by default (`config.ts:23`), so neither the CI check nor Render can reach it. HOST and PORT (my A6) still aren't mentioned anywhere.

**N5. AC-8 says "no workflow has a database URL", but the `image` job needs the local Compose URL, and `make test` uses the URLs from `.env.example`.** AC-8 should say "no staging or prod database URL", as NFR-1 and `checks.md` already do.

**N6. The `--yes` flag breaks `make test`.** `scripts/test-all.mjs:235` runs `dist/app/cli/seed.js` without `--yes`, so `checks.md` needs to say the E2E step passes the flag. The two docs also spell the command differently: `architecture.md` has `db:seed --yes`, `checks.md` has `npm run db:seed -- --yes`.

### Smaller points

- **AC-5:** `buildSeed` creates no bookings, so before PR 2 staging has no cancelled bookings to backfill. The check should say you make and cancel a booking through the API first. Batching also isn't visible with one or two rows.
- **AC-6 flow:** when the deploy fails, the `deploy` job polls for the full 15 minutes before it goes red. "A redeploy succeeds" doesn't say how you trigger it: re-running the job or a manual deploy in Render.
- **Concurrency:**
  - With `cancel-in-progress: false`, GitHub keeps only one pending run per group. A third push cancels the second one while it waits, so not every push gets deployed. That's fine, but the Goal says every push deploys.
  - The group sits only on `deploy`. If an older run's `image` job finishes later than a newer one's, the older SHA can deploy last. Putting the group on the whole workflow for pushes to `main` avoids that.
- **Polling:** 15 minutes is also about how long Render waits for a health check before it fails a deploy, so the job and Render give up at about the same time. That's fine.

### Still open from round 1

1. HOST `0.0.0.0` and Render's `PORT` (A6, and now N4).
2. Where the start sequence lives (`main.ts`, `start.mjs` or the entrypoint), and whether it's skipped for `STORAGE=memory` and in `buildApp` tests.
3. The format of data and index migrations (SQL or TS), how the runner splits a data migration into batches, and the `Dockerfile` copying `migrations/`.
4. `/ready` is now just a database ping. If the database blips, Render can restart the instance, and the restart fails the schema step and exits. The logs from Render's health-check requests also crowd the AC-4 evidence.
5. Confirming that zero-downtime deploys work on Render's free plan.
6. AC gaps:
   - FR-2 settings have no check (no bypass, no force push, merge commits only).
   - AC-1 still doesn't list a module-boundary failure, a coverage drop or a failing E2E.
   - Nothing checks the 60-second limit or the rebuild of an invalid index.
   - "Each kind has its own journal" has no check.
   - NFR-6 has no AC. Mark it as a design statement if that's intended.
7. AC-10: the test database is already migrated in global setup, so two parallel schema runs are both no-ops. The test needs a fresh schema or database.

### Formatting

`npx prettier --check` fails on `docs/architecture.md`, `docs/api.md` and `standards/checks.md`, because the edited table rows aren't aligned. In `api.md`, the `503` row also has an extra empty cell (`… exhausted | |`), which is a real table error. Running `npm run format` on these files would fix it, but I didn't run it.

### Questions

1. For N1, should the schema step take the lock first and then set `lock_timeout`, or retry the try-lock for up to 60 s?
2. For N2, what value goes into `cancelled_at` for old rows? And should the data migration rerun on every start or stay journaled with the gap documented?
3. For N3, can AC-6 use an open transaction holding ACCESS SHARE (`SELECT … FROM booking`) instead of ACCESS EXCLUSIVE?
4. For N4, should the `image` job use `--network host` or `host.docker.internal`, and which local database? Should the Dockerfile set `HOST=0.0.0.0` and take Render's `PORT`?
5. For open item 3, are data migrations SQL run in a loop until zero rows change, or TS modules?
6. Should the concurrency group move to the whole workflow for pushes to `main`?

---

## Prompt 3

> My answers:
>
> B5: FR-1 now lists "unit tests with coverage thresholds".
> 1 (N1): Lock first, then lock_timeout. One dedicated connection: pg_advisory_lock (waits; the wait counts toward the 60-second limit), then SET lock_timeout = '5s', then Drizzle's migrator on the same connection.
> 2 (N2): Old rows get cancelled_at = created_at: the real time was never recorded; created_at is the earliest possible value, comes from the row (so the Clock rule holds, unlike now()) and is the same on every run; documented as a lower bound. To avoid the gap, the backfill ships one release after the code that writes the column. Three PRs: PR 1 infrastructure; PR 2 schema migration + cancel code + index migration; PR 3 data migration. It stays journaled.
> 3 (N3): Yes. AC-6 uses an open transaction reading booking; the old release keeps serving, stalled up to 5 s.
> 4 (N4): The image job starts Compose Postgres itself and runs the image with --network host against the local database from .env.example. The Dockerfile sets HOST=0.0.0.0; the port comes from PORT. Local default stays 127.0.0.1.
> N5: AC-8 says "no staging or prod database URL".
> N6: The E2E step of make test passes --yes; the command is spelled npm run db:seed -- --yes everywhere.
> 5: Data migrations are SQL files, one statement with LIMIT $1 (DATA_MIGRATION_BATCH_SIZE, default 500), repeated with one commit per batch until it changes no rows. Index migrations: one CREATE INDEX CONCURRENTLY per file, the file name without its number is the index name; an existing invalid index (pg_index.indisvalid = false) is dropped concurrently and rebuilt. Journals: drizzle.data_migrations and drizzle.index_migrations. The Dockerfile copies migrations/.
> 6: Workflow-level concurrency per ref, cancel-in-progress only for pull requests. The Goal now says staging is updated to a checked image of the latest commit, not that every push deploys.
>
> Smaller points: AC-5 now says I create and cancel bookings through the API before PR 2; batching is checked by an integration test with batch size 2 (AC-12). AC-6: the deploy job goes red after 15 minutes; the redeploy is "Re-run failed jobs".
>
> Round 1 open items:
> 1: closed by N4.
> 2: The start sequence is in src/app/main.ts, only with STORAGE=postgres; buildApp never migrates. npm run db:migrate runs all three kinds in order and waits, for tests and local use.
> 3: see answer 5.
> 4: /ready stays a database ping (ready = can serve requests). If the database is down long enough for Render to restart the instance, the restarts fail the schema step until it's back; nothing could be served anyway, and with a healthy database there is no loop. Written in ADR-0007 Consequences. /ready and /health are not logged.
> 5: ADR-0006 now cites Render's docs: zero-downtime deploys for all service types unless a persistent disk is attached; free services can't have one. AC-9 checks it with a curl loop during the deploy.
> 6: AC-1 adds module boundaries, coverage and E2E. New AC-11 (FR-2: gh api output of the ruleset and merge settings). New AC-12 (schema-step limit, invalid index rebuild, batches, separate journals, reruns). NFR-6 is marked as a design statement.
> 7: AC-10 uses a fresh temporary database created and dropped by the test.
>
> Prettier: formatted; the extra cell in the api.md 503 row is removed.
>
> Files updated locally, not committed: specs/04-cicd.md, adr/0006, adr/0007, docs/architecture.md, docs/api.md, standards/checks.md. Re-read the diff and check it against my answers, the code and the course limits. Anything unresolved or contradictory? Do not change any files.

## Answer 3

The diff matches nearly all your answers, and none of the course limits are broken: the runner never gets a staging URL, there is no SSH, the image migrates itself on start the same way everywhere, schema, data, index and seed are separate steps, and Render's `/ready` check gates traffic. I found 3 real problems, 4 that need wording or a decision, and a few smaller points. I didn't change any files.

### Real problems

**R1. The extra cell in `api.md` is still there.** The `503` row in the error table still ends with `… exhausted | |` (an empty fourth cell after a three-column header). Prettier accepts it, so the format check passes, but the row is still malformed.

**R2. PostgreSQL has no `UPDATE … LIMIT`.** "One statement with `LIMIT $1`" only works if the limit sits in a subquery, for example:

```sql
UPDATE booking SET cancelled_at = created_at
WHERE id IN (SELECT id FROM booking
             WHERE status = 'CANCELLED' AND cancelled_at IS NULL
             LIMIT $1 FOR UPDATE SKIP LOCKED)
```

`ADR-0007` and `architecture.md` should say the limit goes in a subquery. Otherwise the first data migration will be written as invalid SQL.

**R3. "The repository is public, so the package is public" is probably wrong.** As far as I know, a new GHCR container package starts private even when the workflow runs in a public repository. Linking the package to the repository gives the repository's access rules, not its visibility. Please check GitHub's docs, or check after the first push. If I'm right, you have to switch the package to public once in its settings, or Render's first pull fails. `ADR-0006` and FR-3 should mention that one-time step.

### Need wording or a decision

**D1. AC-12 "the schema step exits when it hits its limit (a shorter limit in the test)".** Nothing in the docs makes the limit configurable. An exit can't be observed inside Vitest either, because `process.exit` would kill the test run. One fix: make the limit an env var with a 60 s default, and have the test start a child process and check its exit code. A schema runner that throws, with `main.ts` turning that into the exit, would also work.

**D2. An index that is valid but not in the journal.** The runner rebuilds an invalid index. But if the process dies after `CREATE INDEX CONCURRENTLY` succeeds and before the journal row is written, the next start hits "already exists". The rule should say: valid and present means only record it in the journal, invalid means drop and rebuild.

**D3. AC-6 may stall bookings more than once.** When the new instance exits, Render may start it again before it gives up on the deploy. Each attempt queues an `ALTER` that blocks `booking` for up to 5 s. "Stalled for up to 5 s" holds per attempt, not in total. The Render deploy log will show how many attempts there were, so the AC wording could say "per attempt".

**D4. The AC-11 check name.** The ruleset stores the required check by job name, `check`. "CI / check" is only how the GitHub UI shows it. The `gh api` output will show `"context": "check"`, so AC-11 should name it that way.

### Smaller points

- **AC-12 batch count:** with batch size 2 and 5 rows, the runner runs 4 statements: 2 + 2 + 1 rows, then one that changes 0 rows. "Changes 5 rows in 3 batches" is right, but say whether the empty fourth run counts.
- **Making an invalid index in the test:** `CREATE INDEX CONCURRENTLY` on a non-unique index rarely fails by itself. The usual tricks are a failing `UNIQUE` concurrent build, or `UPDATE pg_index SET indisvalid = false`. The second needs a superuser, which the Compose user is. It's an implementation choice, but worth knowing now.
- **Test databases:** the "Test levels" part of `checks.md` still says integration tests run only against `TEST_DATABASE_URL`. AC-10's temporary database (created and dropped by the test, which needs the CREATEDB right) should be added there.
- **Definition of Done:** two new rules could go under "Migrations" in `standards/definition-of-done.md`, which wasn't changed:
  - a backfill ships one release after the code that writes the column;
  - indexes from index migrations are not declared in the Drizzle schema.
- **Local `npm start` now migrates:** with `STORAGE=postgres` it migrates the dev database on start. That's the point of the change, but it also means a staging URL left in `.env` for seeding would migrate staging from your machine. Passing the URL for one command only, e.g. `$env:DATABASE_URL=…` in PowerShell, avoids that.

### Checked and consistent

- **B5:** FR-1 now lists coverage.
- **N1:**
  - The schema step uses one dedicated connection: advisory lock, then `SET lock_timeout`, then Drizzle's migrator.
  - Drizzle's migrator works on a single `pg.Client`.
  - The 60 s limit includes the wait for the lock.
- **N2 and the three PRs:**
  - Rows cancelled by the PR 1 release during the PR 2 deploy stay NULL until PR 3 sets them to `created_at`, so no row is missed.
  - Using `created_at` keeps the Clock rule.
  - AC-5 checks both kinds of rows.
- **N3, N5, N6:** done.
- **N4:**
  - Compose runs on the `image` job's own runner and the image runs with `--network host`, which works on Linux runners.
  - The Dockerfile sets `HOST=0.0.0.0` and the port comes from `PORT`.
- **Concurrency:** one workflow-level group per ref, cancelling only PR runs. Pushes to `main` deploy in order, and a waiting run is replaced by a newer one; the Goal wording matches.
- **"Re-run failed jobs" in AC-6:** it re-runs only `deploy` and reuses the image already in GHCR.
- **Round 1 items 1–7:** all closed in the docs.

### Questions

1. **R2:** are you OK with the subquery form (`WHERE id IN (SELECT … LIMIT $1 FOR UPDATE SKIP LOCKED)`) written into ADR-0007 and `architecture.md`?
2. **R3:** will you make the GHCR package public by hand after the first push, and note that one-time step in ADR-0006?
3. **D1:** should the schema-step limit be an env var with a 60 s default and the test a child process, or should the runner throw and `main.ts` exit?
4. **D2:** "valid and present → only record it; invalid → drop and rebuild". Is that the rule?

---

## Prompt 4

> My answers:
>
> R1: The 503 row in api.md now has three cells.
> 1 (R2): Subquery form, but without SKIP LOCKED: if all remaining rows were locked by live traffic, the statement would change 0 rows, the loop would end and the journal would record the migration with rows left. Without it the UPDATE waits for them briefly. Written in ADR-0007 and architecture.md.
> 2 (R3): You're right; GitHub's docs say a linked package inherits access permissions but not visibility. The Dockerfile sets org.opencontainers.image.source; after the first push I make the package public once. ADR-0006 and FR-3 say so, and ADR-0006 lists the first-deploy order (merge PR 1 -> image pushes -> deploy fails -> make public -> create Render DB and service -> add hook secret -> re-run failed jobs).
> 3 (D1): The runner throws; main.ts logs and exits with code 1. The limit is a runner parameter (60 s in main.ts); on hitting it the runner closes its connection, so PostgreSQL rolls back and releases the lock. The test passes 2 s and expects a rejection.
> 4 (D2): Yes: valid and missing from the journal -> only recorded; invalid -> dropped concurrently and rebuilt.
> D3: AC-6 says "up to 5 s per start attempt".
> D4: AC-11 names the check "check"; other mentions about the ruleset fixed.
>
> Smaller points: AC-12 now says 3 batches change rows and a 4th run changes none and ends the loop; the invalid index is made with UPDATE pg_index SET indisvalid = false (Compose superuser). "Test levels" in checks.md says the migration tests create and drop temporary databases on the TEST_DATABASE_URL server (CREATEDB), and the E2E step runs seed with --yes. The DoD "Migrations" section has the backfill and index rules. NFR-1, ADR-0006 and checks.md say the staging URL is passed for one command only and never stored in .env, since npm start migrates.
>
> Files updated locally, not committed: specs/04-cicd.md, adr/0006, adr/0007, docs/architecture.md, docs/api.md, standards/checks.md, standards/definition-of-done.md. Re-read the diff and check it against my answers, the code and the course limits. Anything unresolved or contradictory? Do not change any files.

## Answer 4

The docs now agree with each other and with your answers, and the course limits all hold. I found one real problem in how the schema step stops, and one ordering rule in the index runner that should be written down. I didn't change any files; `prettier --check` passes on all seven.

### Real problem: closing the connection doesn't stop the query on the server

ADR-0007 says that when the schema step hits its limit, the runner closes its connection, "PostgreSQL rolls the transaction back and releases the lock". That isn't reliable. While a backend is waiting for a lock or running a statement, PostgreSQL doesn't notice that the client is gone. It only finds out when it next tries to send a result. So the backend outlives the process that started it:

- **While waiting for the advisory lock** (the AC-12 case): `lock_timeout` isn't set yet, so the orphaned backend keeps waiting with no time limit. When the other connection releases the lock, the orphan gets it for a moment. The test's cleanup also fails: `DROP DATABASE` refuses a database that still has a session.
- **While running a long migration statement**: the orphan keeps its locks until the statement ends. The previous release stays blocked on `booking`, and the next start attempt waits on the schema lock and uses up its own 60 s.

Possible fixes:

- Set `statement_timeout` on the dedicated connection to the time left before the limit. The server then cancels `pg_advisory_lock` and the migration statements itself.
- Or cancel the query with `pg_cancel_backend(pid)` from a second connection before throwing.
- Or set `client_connection_check_interval` (PostgreSQL 14+), so the server notices the lost client during a long statement.
- In the tests, drop the temporary databases with `DROP DATABASE … WITH (FORCE)` in any case.

### Needs writing down: the index lookup runs after the try-lock

While `CREATE INDEX CONCURRENTLY` is still building, the index already exists with `indisvalid = false`. If an instance looked the index up without holding the index lock, it would take another instance's build in progress for a failed one and drop it. The try-lock prevents that only if the lookup happens after the lock is taken. ADR-0007 says "before running a file, the runner looks the index up". It should say "after taking the index lock".

### Smaller points

- **AC-6:** you keep a transaction open from your machine until Render gives up on the deploy, which may be several attempts. Check that Render Postgres doesn't set `idle_in_transaction_session_timeout`. If it does, the transaction could be closed before the deploy fails.
- **First deploy:** creating the Render service from the image already deploys it once. "Re-run failed jobs" then deploys the same image a second time and checks `/version`. That's harmless.
- **Re-run and the new secret:** the re-run sees the deploy hook secret you added after the first run. As far as I know, a re-run reads secrets when it runs, not from the original run.

### Checked and consistent

- R1: the `503` row in `api.md` now has three cells.
- R2: the batch limit is in a subquery with no `SKIP LOCKED`, and the reason is written down. Live traffic only cancels single bookings, so no deadlocks are possible.
- R3: the package is made public once by hand; the `org.opencontainers.image.source` label and the first-deploy order are in ADR-0006, FR-3 and `checks.md`.
- D1: the runner throws, the limit is a runner parameter (60 s in `main.ts`, 2 s in the test), and `main.ts` exits with code 1.
- D2, D3, D4: done.
- AC-12 batch count, the invalid index made with `UPDATE pg_index`, temporary databases in `checks.md`, the new Definition of Done rules: all done.
- The staging URL is set for one command only and never stored in `.env`. Node lets a variable already set in the environment win over `.env`, so `--env-file-if-exists=.env` doesn't override it.

### Questions

1. Which fix for the orphaned backend: `statement_timeout` set to the time left, `pg_cancel_backend` from a second connection, or `client_connection_check_interval`? And should the tests use `DROP DATABASE … WITH (FORCE)`?
2. Can ADR-0007 say the index runner looks the index up only after taking the index lock?

---

## Prompt 5

> My answers:
>
> 1: Both pg_cancel_backend and statement_timeout. On hitting the limit the runner cancels its query from a second, short connection (pg_cancel_backend(pid)), then closes its connection and throws. The dedicated connection also has statement_timeout = 60s as a backstop if the process dies before it can cancel, so an orphaned session lives at most 60 s. Not client_connection_check_interval: statement_timeout already bounds that case. Tests drop temporary databases with DROP DATABASE ... WITH (FORCE). AC-12 also checks that the runner's session is gone from pg_stat_activity after it throws. Written in NFR-4, AC-12, ADR-0007, architecture.md and checks.md.
> 2: Yes. ADR-0007 and architecture.md say the index runner looks the index up only after taking the index lock, and why.
>
> Smaller points: AC-6 now starts the session with SET idle_in_transaction_session_timeout = 0, which overrides a server default for that session. ADR-0006 says creating the Render service already deploys once and the re-run deploys the same image again. The re-run reading the new secret I'll confirm during the first deploy.
>
> Files updated locally, not committed: specs/04-cicd.md, adr/0006, adr/0007, docs/architecture.md, standards/checks.md. Re-read the diff and check it against my answers, the code and the course limits. Anything unresolved or contradictory? If not, say the spec is ready for implementation. Do not change any files.

## Answer 5

No contradictions are left. The spec is ready for implementation. There's one small wording nit, and I didn't change any files.

**The nit:** ADR-0007 and `architecture.md` fix `statement_timeout = 60s`, while the step's limit is a runner parameter (60 s in `main.ts`, 2 s in AC-12). It's cleaner to say `statement_timeout` is set to the runner's limit. With a fixed 60 s the test still passes, because the cancel is what's being checked there. But with a shorter limit, an orphaned session would outlive it. You can fix this while implementing.

**Checked against your answers and the course limits:**

- **Stopping the schema step:**
  - The runner cancels its query with `pg_cancel_backend(pid)` from a second connection, then closes its connection and throws. That works whether the backend is waiting for the advisory lock, waiting for a table lock, or running a statement.
  - If the process dies first, `statement_timeout` limits the orphaned session to one statement of at most 60 s, because a dead client can't send the next one.
  - The cancel runs as the same database user, so it needs no extra rights.
  - NFR-4, AC-12 (session gone from `pg_stat_activity`) and `checks.md` (`DROP DATABASE … WITH (FORCE)`) all say this.
- **Index lookup:** ADR-0007 and the `indexes` row in `architecture.md` both say it happens only after taking the index lock, with the reason.
- **AC-6:** `SET idle_in_transaction_session_timeout = 0` is a per-session setting, so it overrides any server default for your session.
- **First deploy:** ADR-0006 says creating the Render service deploys once and the re-run deploys the same image again. You'll confirm that the re-run reads the new secret during that first deploy; nothing in the spec depends on it beyond that run.
- **Course limits:**
  - No CI job gets a staging or prod database URL.
  - No SSH: the deploy is an HTTPS hook whose URL is a secret.
  - The image migrates itself on start, the same way on staging and prod.
  - Schema, data and index migrations and seed are separate steps.
  - Blue-green comes from Render's `/ready` health check.
- **Formatting:** all seven changed files pass `prettier --check`.

When you commit, the spec change should come before any code (DoD, "Spec and decisions").
