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
