# 04 — CI that blocks merges, CD to staging

## Problem

CI runs the tests, but it doesn't check commit messages, and nothing is deployed: there is no image, no staging environment, and migrations run only as a manual CLI.

## Goal

A PR can be merged only with green CI; every push to `main` deploys the tested image to a staging environment on the internet without downtime, with migrations run by the image itself.

## Functional requirements

- FR-1: CI runs on every PR and on every push to `main`: `make test` (format, lint, types, module boundaries, unit, in-memory, integration and E2E tests, build) and commitlint on every commit of the PR (merge commits are skipped).
- FR-2: `main` changes only through a PR with the required CI check; no bypass for admins; no force push; merge commits only.
- FR-3: On a push to `main`, after `make test` passes, CI builds a Docker image with `GIT_SHA` baked in and pushes it to GHCR as `ghcr.io/fererra/node:<sha>`.
- FR-4: Then CI calls the Render deploy hook with that image. The staging service is reachable at its public `onrender.com` URL, and `GET /version` returns `<sha>`.
- FR-5: On container start the image runs, in this order: schema migrations (blocking, before the server accepts traffic); then the server starts; `GET /ready` returns `200` only when the database is reachable and schema migrations are applied. After that, in the background: data migrations, then index migrations. The three kinds live in separate folders and are recorded separately.
- FR-6: Seed is a separate command (`db:seed`), never run on start; on staging I run it by hand from my machine.
- FR-7: Blue-green: Render's health check is `/ready`, so a new version gets traffic only when ready; if it never becomes ready, the deploy fails and the old version keeps serving.

## Non-functional requirements

- NFR-1: The CI runner has no staging or prod database credentials; `DATABASE_URL` exists only in Render's environment.
- NFR-2: No SSH from GitHub Actions: deployment is an HTTPS call to the deploy hook, whose URL is a GitHub secret.
- NFR-3: Schema migrations are backward compatible with the previous release (expand, then contract in a later release), because the old version serves while the new one starts.
- NFR-4: Schema migrations use `lock_timeout` and a startup time limit; index migrations use `CREATE INDEX CONCURRENTLY` outside a transaction, are not bound to the startup limit and are safe to rerun after a failure; data migrations run in batches and are idempotent.
- NFR-5: Only one instance runs migrations at a time (advisory lock).
- NFR-6: Prod would use the same image and the same start sequence, so a migration that succeeds on staging succeeds on prod.

## Design

Platform and deploy: ADR-0006 (Render web service from a GHCR image + Render Postgres). Migrations without downtime: ADR-0007. Demo migrations: an index on `booking(showtime_id)` and a data migration that lower-cases user emails.

## Acceptance criteria

- AC-1 (covers FR-1, FR-2): a PR with a formatting error, a lint error, a type error, a failing test, a broken build or a non-conventional commit message is red and can't be merged — check: one test PR, one broken commit at a time, CI run links.
- AC-2 (covers FR-1): a clean PR is green and mergeable — check: the lab PR.
- AC-3 (covers FR-3, FR-4): after merge, the image `ghcr.io/fererra/node:<sha>` exists and staging `/version` returns `<sha>` — check: CI run link, `curl https://<staging>/version`.
- AC-4 (covers FR-5): staging logs show schema migrations before the server starts, then data and index migrations after `/ready` — check: Render logs in `docs/evidence/`.
- AC-5 (covers FR-5, NFR-4): the demo index is created `CONCURRENTLY` and the demo data migration runs once (a second start does nothing) — check: logs of two starts.
- AC-6 (covers FR-7): a deploy whose `/ready` never returns `200` fails, and staging keeps answering with the previous `/version` — check: Render deploy log, `curl` before and after.
- AC-7 (covers FR-6): seed runs only by hand — check: start logs contain no seed; `db:seed` run from my machine.
- AC-8 (covers NFR-1, NFR-2): the workflow has no database URL and no SSH step; the deploy hook is a secret — check: review of `.github/workflows/`.
- AC-9 (covers NFR-3): the demo schema change is additive; a rule for expand/contract is in `docs/architecture.md` — check: review.
- AC-10 (covers NFR-5): two instances starting at once don't run migrations twice — check: test with two migration runs in parallel against the test database.

## Out of scope

- Deploying prod (one free Render Postgres per workspace); prod is described in ADR-0006 only.
- Custom domain, automatic rollback, keeping staging awake (the free service sleeps after 15 minutes without traffic, so the first request takes about a minute).
- Backups of the staging database (seed data only).

## Open questions

- none
