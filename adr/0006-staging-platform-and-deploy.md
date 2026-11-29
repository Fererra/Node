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

- CI (on every PR and every push to `main`, after `make test`) builds the image with the short `GIT_SHA`, starts PostgreSQL from Docker Compose on its own runner, runs the image with `--network host` against that local database and checks `/ready` and `/version`; then, on `main` only, it pushes the image to GHCR. The Dockerfile sets the `org.opencontainers.image.source` label, so the package is linked to the repository and the workflow's `GITHUB_TOKEN` can push to it.
- `check` and `image` are both required status checks, so a broken Dockerfile or start sequence blocks the merge instead of turning `main` red.
- A new GHCR package starts private even in a public repository: it inherits the repository's access permissions, not its visibility ([GitHub: Configuring a package's access control and visibility](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)). After the first push I make it public once in its settings; from then on Render pulls it without a registry credential.
- First deploy, in order: merge PR 1 -> `image` pushes the package -> `deploy` fails (Render is not set up yet) -> I make the package public -> I create Render Postgres and the web service from that image (this already deploys it once) -> I add the deploy hook secret -> "Re-run failed jobs" deploys the same image again and checks `/version`.
- The image listens on `0.0.0.0` (set in the Dockerfile) and on the port from `PORT`, which Render sets. Locally the default host stays `127.0.0.1`.
- On `main`, CI then calls the deploy hook (its URL is a GitHub secret) with the image URL in the URL-encoded `imgURL` parameter; everything in it except the tag must match the service's image `ghcr.io/fererra/node`, or Render rejects the request ([Render: Deploy a prebuilt Docker image](https://render.com/docs/deploy-an-image)). Then it polls the public `/version` (the `STAGING_URL` repository variable) until it shows the new SHA, so a failed deploy turns the job red.
- The workflow has one concurrency group per ref: on PRs a new push cancels the running run; on `main` runs never cancel each other, so an older commit can't be deployed after a newer one. A run waiting in the queue is replaced by a newer one, so staging goes straight to the latest commit.
- `DATABASE_URL` is set only in Render's environment; no workflow sees it. Outside Render, I use the external URL only from my machine, for seed, set for that one command and never stored in `.env`, because `npm start` migrates whatever `DATABASE_URL` points to.
- Render's health check path is `/ready`.
- Render redeploys every service type with zero downtime unless it has a persistent disk, and free services can't have one ([Render: Deploys](https://render.com/docs/deploys)). AC-9 checks it on staging.
- Prod is not deployed. It would be a second Render service and a second database (a paid plan or another provider), running the same image with the same start sequence.

## Consequences

- Good: no SSH and no database credentials in CI; the deploy hook is the only secret.
- Good: blue-green comes from the platform: a new version that never becomes ready doesn't get traffic, and the old one keeps serving.
- Good: the image that CI started and checked (`/ready`, `/version`) is the one that runs on staging, and `/version` shows which commit it is.
- Good: the image is checked on every PR, so the first time it runs is not after the merge.
- Bad: the first request after 15 minutes of no traffic takes about a minute; this is expected on staging and documented in the spec.
- Bad: the database expires 30 days after creation, so it is created on the day of the first deploy. If staging is needed later, a new database is created; migrations run on start and seed is one command, so it takes minutes.
- Bad: one platform for both app and database; moving the database to Neon (Option B) stays the fallback.
- Bad: every PR waits a few more minutes for the image check.
