# 04 — CI that blocks merges, CD to staging

## Problem

CI runs the tests, but it doesn't check commit messages, and nothing is deployed: there is no image, no staging environment, and migrations run only as a manual CLI.

## Goal

A PR can be merged only with green CI; after every push to `main`, staging on the internet is updated without downtime to a checked image of the latest commit, with migrations run by the image itself.

## Functional requirements

- FR-1: CI runs on every PR and on every push to `main`: `make test` (format, lint, types, module boundaries, unit tests with coverage thresholds, in-memory, integration and E2E tests, build) and commitlint on every commit of the PR (merge commits are skipped).
- FR-2: `main` changes only through a PR with the required CI checks; no bypass for admins; no force push; merge commits only.
- FR-3: On every PR and every push to `main`, after `make test` passes, CI builds a Docker image with `GIT_SHA` (short SHA) baked in, starts it on the runner against PostgreSQL from Docker Compose (the local database from `.env.example`) and checks `/ready` = `200` and `/version` = the SHA; only on a push to `main` it then pushes the image to GHCR as `ghcr.io/fererra/node:<sha>`. A new GHCR package starts private, so after the first push I make it public once by hand.
- FR-4: Then CI calls the Render deploy hook with that image and polls the public staging `GET /version` until it returns `<sha>` (up to 15 minutes, since staging may be asleep); the job fails otherwise.
- FR-5: On container start (`src/app/main.ts`) the image runs schema migrations (blocking, before the server listens), then starts the server on `0.0.0.0` and the port from `PORT` (Render sets it); `GET /ready` returns `200` while the database is reachable. After that, in the background: data migrations, then index migrations. Each kind has its own folder, journal and advisory lock. With `STORAGE=memory` nothing is migrated, and `buildApp` never migrates.
- FR-6: Seed is a separate command (`npm run db:seed -- --yes`), never run on start; it refuses to run without `--yes` and prints the target host and database. The E2E step of `make test` passes `--yes` for its own database; on staging I run it by hand from my machine.
- FR-7: Blue-green: Render's health check is `/ready`, so a new version gets traffic only when ready; if it never becomes ready or exits, the deploy fails and the old version keeps serving.

## Non-functional requirements

- NFR-1: No CI job has a staging or prod database URL; the staging URL is set in Render's environment and used outside Render only from my machine, for seed, passed for that one command and never stored in `.env` (`npm start` migrates whatever `DATABASE_URL` points to).
- NFR-2: No SSH from GitHub Actions: deployment is an HTTPS call to the deploy hook, whose URL is a GitHub secret.
- NFR-3: Schema migrations are backward compatible with the previous release (expand, then contract in a later release), because the old version serves while the new one starts.
- NFR-4: The schema step has a 60-second limit and applies its migrations with `lock_timeout = 5s`; if it fails or hits the limit, its query is cancelled on the server and the process exits, so no orphaned session keeps waiting or holding locks. Data migrations are SQL statements that the runner repeats batch by batch until a statement changes no rows, so they are idempotent. Index migrations use `CREATE INDEX CONCURRENTLY`, are not bound to the startup limit and are safe to rerun: an index left invalid by a failed build is dropped and rebuilt, and a valid one missing from the journal is only recorded. A failed background step is logged and retried on the next start; the server keeps running.
- NFR-5: The schema step first takes a blocking advisory lock (the wait counts toward the 60-second limit) and only then sets `lock_timeout`; data and index migrations take their own locks with try-lock and skip when another instance holds them, so a long index build never blocks a new instance's schema step.
- NFR-6 (design statement, not checked: there is no prod): prod would use the same image and start sequence, so a migration that succeeds on staging is expected to succeed on prod.

## Design

Platform and deploy: ADR-0006. Migrations: ADR-0007, `docs/architecture.md#migrations`. Demo migrations, one of each kind, in three PRs:

- PR 1: infrastructure (image, CI jobs, migration runners, `/ready`), no demo migrations.
- PR 2: a schema migration adds the nullable column `booking.cancelled_at`, and cancelling a booking writes it from then on (the API doesn't show it); an index migration creates `booking(showtime_id)` concurrently.
- PR 3: a data migration sets `cancelled_at = created_at` for bookings cancelled before PR 2, in batches. The real cancellation time was never recorded; `created_at` is the earliest possible value, comes from the row rather than the database clock, and is the same on every run. It ships a release later so that the release serving during its deploy already writes `cancelled_at`, and no cancellation is missed.

## Acceptance criteria

- AC-1 (covers FR-1, FR-2, FR-3): a PR with a formatting error, a lint error, a type error, a module-boundary violation, a failing unit test, coverage below the thresholds, a failing integration or E2E test, a broken build or a non-conventional commit message is red and can't be merged — check: one test PR, one broken commit at a time, CI run links.
- AC-2 (covers FR-1, FR-3): a clean PR is green and mergeable — check: the lab PRs.
- AC-3 (covers FR-3, FR-4): after a merge, CI checks the image, pushes `ghcr.io/fererra/node:<sha>`, and the deploy job sees `/version` = `<sha>` on staging — check: CI run link, `curl https://<staging>/version`.
- AC-4 (covers FR-5): staging logs show the schema step before the server listens, then data and index steps after it — check: Render logs in `docs/evidence/`.
- AC-5 (covers FR-5, NFR-4): before PR 2, I create and cancel a few bookings through the staging API; after PR 2 the index is built `CONCURRENTLY` and is valid; after PR 3 those bookings have `cancelled_at = created_at`, bookings cancelled after PR 2 keep their own value, and a second start changes nothing — check: `psql` before and after, logs of two starts.
- AC-6 (covers FR-7, NFR-4): with an open transaction reading `booking` from my machine (`SET idle_in_transaction_session_timeout = 0; BEGIN; SELECT 1 FROM booking LIMIT 1;`), the deploy of PR 2 hits `lock_timeout`, exits and fails, while staging keeps answering with the previous `/version` and keeps serving bookings (stalled for up to 5 s per start attempt while the migration waits; the deploy log shows the attempts); the deploy job goes red; after the transaction ends, "Re-run failed jobs" deploys the same image successfully — check: Render deploy log, CI run links, `curl` before, during and after.
- AC-7 (covers FR-6): seed never runs on start and refuses to run without `--yes` — check: start logs; a run without the flag.
- AC-8 (covers NFR-1, NFR-2): no workflow has a staging or prod database URL or an SSH step; the deploy hook is a secret — check: review of `.github/workflows/`.
- AC-9 (covers NFR-3, FR-7): the demo schema change only adds a nullable column, and the previous release keeps working on the migrated database; staging answers throughout a deploy — check: review; `curl` of `/version` and a booking request in a loop during the deploy of PR 2.
- AC-10 (covers NFR-5): two migration runs in parallel against a fresh temporary database: schema runs once and the second run waits for the schema lock, then has nothing to apply; a background step held by one run is skipped by the other — check: integration test.
- AC-11 (covers FR-2): the ruleset on `main` requires a PR and the `check` and `image` statuses, has no bypass list and blocks force pushes; the repository allows merge commits only — check: `gh api` output in `docs/evidence/`.
- AC-12 (covers NFR-4): the schema runner throws when it hits its limit (2 s in the test) while another connection holds the schema lock, and afterwards its session is gone from `pg_stat_activity`; a data migration with batch size 2 changes 5 rows in 3 batches, then a 4th run changes none and ends the loop; an index made invalid in the test (`UPDATE pg_index SET indisvalid = false`) is dropped and rebuilt, and a valid one missing from the journal is only recorded; each kind is recorded only in its own journal, and a rerun applies nothing — check: integration tests.

## Out of scope

- Deploying prod (one free Render Postgres per workspace); prod is described in ADR-0006 only.
- Custom domain, automatic rollback, keeping staging awake (the free service sleeps after 15 minutes without traffic, so the first request takes about a minute).
- Backups of the staging database (seed data only).

## Open questions

- none
