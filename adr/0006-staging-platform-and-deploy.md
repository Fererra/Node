# ADR-0006: Staging on Render from a GHCR image, deployed by a hook

- Status: accepted
- Date: 2026-11-28

## Context

Lab 4 (spec `specs/04-cicd.md`) needs a staging environment on the internet that is deployed on every push to `main`. The course sets hard limits: the CI runner must not get access to the staging or prod database, migrations run when the container starts, the same mechanism must work on prod, there is no SSH from GitHub Actions to the machine, and a new version must not get traffic until it is ready (blue-green). Staging must live until the last lab (deadline 19 December 2026). I have no budget, so the platform must have a free tier without a credit card.

## Decision Drivers

- Free, without a credit card, for at least the rest of the course.
- Blue-green built in: traffic only to a ready instance; a failed deploy keeps the old one.
- Deploy without SSH and without giving the runner any database credentials.
- The image that passed CI is the one that runs on staging.
- Little setup: one person, one week.

## Considered Options

### Option A: Render web service from a GHCR image + Render Postgres

CI builds the image with `GIT_SHA`, pushes it to GHCR and calls Render's deploy hook with the image URL. Render health-checks the new instance and switches traffic only when it is healthy.

- Pros: free without a card; zero-downtime deploys with a health check path (a failed check keeps the old instance); deploy by an HTTPS hook, no SSH; the tested image is the deployed one; app and database on one platform with an internal connection.
- Cons: the free web service sleeps after 15 minutes without traffic and takes about a minute to wake; the free database expires 30 days after creation and has no backups; only one free database per workspace, so no separate prod database.

### Option B: Render web service + Neon Postgres

Same deploy as A, but the database is Neon's free plan.

- Pros: the database doesn't expire; separate free projects for staging and prod.
- Cons: two platforms and two dashboards; the database sleeps separately (after 5 minutes), so a cold request can wait for both; the connection goes over the internet.

### Option C: Fly.io with the `bluegreen` deploy strategy

- Pros: blue-green as a first-class deploy strategy; deploy from an image.
- Cons: no free tier for new accounts, only a short trial; a credit card is needed to keep running.

### Option D: Google Cloud Run + a managed Postgres

- Pros: generous free tier; revisions get traffic only when ready.
- Cons: needs a billing account with a card; IAM and workload identity setup for GitHub Actions; a separate database provider.

### Option E: Railway

- Pros: deploy from an image, health checks.
- Cons: the free plan gives $1 of usage a month and sleeps; not enough for an app and a database until the end of the course.

### Option F: A VPS with Docker, Watchtower and a reverse proxy

The server pulls new images itself, so there is no SSH from CI.

- Pros: full control; nothing sleeps.
- Cons: costs money; blue-green, HTTPS and health checks are mine to build; most work.

## Decision

Option A: a Render web service that runs `ghcr.io/fererra/node:<sha>`, with Render Postgres in the same workspace.

- CI (on a push to `main`, after `make test`) builds the image with `GIT_SHA`, pushes it to GHCR and calls the deploy hook with the image URL. The hook URL is a GitHub secret.
- `DATABASE_URL` is set only in Render's environment; the workflow never sees it.
- Render's health check path is `/ready`.
- Prod is not deployed. It would be a second Render service and a second database (a paid plan or another provider), running the same image with the same start sequence.

## Consequences

- Good: no SSH and no database credentials in CI; the deploy hook is the only secret.
- Good: blue-green comes from the platform: a new version that never becomes ready doesn't get traffic, and the old one keeps serving.
- Good: what passed `make test` is exactly what runs, and `/version` shows which commit it is.
- Bad: the first request after 15 minutes of no traffic takes about a minute; this is expected on staging and documented in the spec.
- Bad: the database expires 30 days after creation, so it is created on the day of the first deploy. If staging is needed later, a new database is created; migrations run on start and seed is one command, so it takes minutes.
- Bad: one platform for both app and database; moving the database to Neon (Option B) stays the fallback.
