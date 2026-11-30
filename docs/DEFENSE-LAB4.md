# DEFENSE — Assignment 4: CI that blocks merges, CD to staging

**1. What I implemented and what I asked the AI.** CI that blocks merges into `main`, and CD that deploys every merge to a staging environment on the internet without downtime. CI has two required checks: `check` (`make test` with every test level, plus commitlint on the PR's commits) and `image` (the Docker image is built, started against PostgreSQL and checked through `/ready` and `/version` on every PR). On `main`, the image is pushed to GHCR, and `deploy` calls Render's deploy hook and waits until staging reports the new SHA. The image migrates the database itself on start, with three kinds of migrations (schema, data, indexes). The work went in three PRs: [#5](https://github.com/Fererra/Node/pull/5) infrastructure, [#7](https://github.com/Fererra/Node/pull/7) a schema and an index migration, [#8](https://github.com/Fererra/Node/pull/8) a backfill. The spec (`specs/04-cicd.md`), ADR-0006 and ADR-0007, the answers to every review finding, the GitHub and Render setup, the demonstrations on staging and the evidence are mine. The AI reviewed the spec (5 rounds, `ai/16`), implemented PR 1 (`ai/17`) and PRs 2–3 (`ai/18`).

**2. How the course limits are met.**

- The CI runner never touches the staging database. The only database URL in the workflow is the local one from `.env.example`; the staging `DATABASE_URL` is set only in Render. Seed of staging is run by hand from my machine, with the URL set for that one command.
- Migrations run inside the image on start (`src/app/main.ts`), the same way on staging and on prod. CI only tests them on a temporary database.
- No SSH: the deploy is an HTTPS call to Render's deploy hook, and the hook URL is a GitHub secret.
- Schema migrations block the start, run before the server listens, with `lock_timeout = 5s` and a 60-second limit. Data migrations (batches) and index migrations (`CREATE INDEX CONCURRENTLY`) run in the background after the server listens, so a long index build can't cause a timeout -> crash -> restart loop. Seed is a separate command that refuses to run without `--yes` and never runs on start.
- Blue-green: Render's health check is `/ready`, so a new version gets traffic only when it is ready; if it exits, the deploy fails and the old version keeps serving.
- `/version` returns the deployed SHA, and the deploy job uses it to check the deploy.

**3. Key decisions.**

- _Platform_ (ADR-0006): Render web service from a GHCR image, Render Postgres and a deploy hook. It is free without a card, has zero-downtime deploys with a health check, and needs no SSH and no database credentials in CI. Considered: Render + Neon (two platforms, both sleep), Fly.io (no free tier), Cloud Run (billing account, IAM setup), Railway ($1 a month isn't enough), a VPS with Watchtower (costs money, blue-green by hand).
- _Migrations_ (ADR-0007): three kinds with their own journals and advisory locks, and expand/contract. The schema step takes its lock first and only then sets `lock_timeout`, so a second instance waits instead of failing; on the limit the runner cancels its query with `pg_cancel_backend`, because PostgreSQL doesn't notice a closed client while a statement waits.
- _The backfill ships one release after the code that writes the column._ During a deploy the previous release still serves; if it didn't write `cancelled_at`, rows it cancelled after the backfill would stay `NULL`. That is why there are three PRs, not two. Old rows get `created_at`: the real time was never recorded, and `created_at` is the earliest possible value and comes from the row, not from the database clock.
- _The image is checked on PRs too_, not only on `main`, so a broken Dockerfile is caught before the merge.
- _Trade-offs I accepted:_ one workflow with `check -> image -> deploy` instead of a separate CD workflow (the deploy always waits for the checks of the same commit and uses the same image); `packages: write` is granted on PR runs, but the push step is skipped there; the cancellation time of old bookings is only a lower bound.

**4. Audit: CI really fails.** In a test PR ([#6](https://github.com/Fererra/Node/pull/6), closed without merging) I pushed one broken commit at a time with `--no-verify`: formatting, lint, types, module boundaries, a unit test, coverage, an integration test, an E2E test, the Docker build and a commit message. Each run failed exactly at its own step (table in `docs/evidence/lab4-ci-cd.md`, AC-1). The audit itself needed four redos, and they taught me how CI behaves: an unformatted change stops at `format:check` before it reaches the check I wanted to show, and a push before the previous run finishes cancels it because of `cancel-in-progress`.

**5. Failed deploy and zero downtime.** Before merging PR #7, I opened a transaction on staging that read `booking` and kept it open, and ran a loop that called `/version` and `GET /me/bookings` every 2 seconds. The new release's schema step tried `ALTER TABLE booking ADD COLUMN`, waited exactly 5 seconds, failed with `lock timeout`, and the process exited with code 1. Render failed the deploy on the first attempt, with no restart loop, and the old release kept answering. In the second attempt one request took 4098 ms while the `ALTER` waited in the queue, but every request returned `200` from the old version: that stall is what `lock_timeout` bounds. After `ROLLBACK`, the redeploy applied the migration in 18 ms, built the index in the background, and the loop switched from `4c38187` to `8b213a4` without a single error. Two things I didn't expect: after the failed deploy Render replaced the old version's instance with a new one (its schema step had nothing to apply, so the lock didn't block it), and during the PR #8 deploy two instances started at once, took the schema lock one after another, and the backfill ran only once.

**6. What went wrong and what I learned.**

- The first push to GHCR got `denied`, and I created the Render service from the untagged digest, so Render couldn't pull the image. After the package was public and linked to the repository, the re-run pushed the tag, and the service now points to a tag, not a digest. A failed first deploy left nothing broken, because nothing was serving yet.
- Seed of staging failed with `ECONNRESET`: Render's external connections need TLS, so the URL needs `sslmode`.
- PowerShell passes a JSON array from `Invoke-RestMethod` down the pipeline as one object and sends a body-less POST as a form, so my first scripts on staging created bookings but didn't cancel them.
- Next time I would create the GHCR package and make it public before creating the Render service, and I would wait for each CI run to finish before pushing the next audit case.

**7. Verification** (on `804d150`):

- PRs: [#5](https://github.com/Fererra/Node/pull/5), [#7](https://github.com/Fererra/Node/pull/7), [#8](https://github.com/Fererra/Node/pull/8) — green and merged; audit [#6](https://github.com/Fererra/Node/pull/6).
- Staging: <https://cinema-staging-vnuk.onrender.com/version> returns `{"sha":"804d150"}`.
- Evidence for every acceptance criterion: `docs/evidence/lab4-ci-cd.md`, the request log of the PR 2 deploys: `docs/evidence/lab4-ac6-curl.log`.
- Ruleset on `main`: PR required, `check` and `image` required, no bypass list, no force push, merge commits only (AC-11).
- Spec: `specs/04-cicd.md`; decisions: `adr/0006-staging-platform-and-deploy.md`, `adr/0007-zero-downtime-migrations.md`; AI use: `ai/16`–`ai/18`.
