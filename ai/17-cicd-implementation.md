# 17 — CI/CD implementation (Lab 4)

## Prompt

> Implement PR 1 of spec 04 (specs/04-cicd.md): the infrastructure only, no demo migrations (no cancelled_at, no booking(showtime_id) index, no data migration). Read first: specs/04-cicd.md, adr/0006-staging-platform-and-deploy.md, adr/0007-zero-downtime-migrations.md, docs/architecture.md (Migrations, Rules), docs/api.md (System endpoints), standards/checks.md, standards/definition-of-done.md. The docs are the source of requirements; don't change them. If something in them is unclear, contradicts the code or blocks the work, stop and ask me instead of deciding.
>
> Scope:
>
> 1. Move drizzle/ to migrations/schema/ without changing the migration files or their journal; update drizzle.config.ts and the migrator path. Existing databases must see nothing new to apply.
> 2. Config: HOST (default 127.0.0.1), PORT, DATA_MIGRATION_BATCH_SIZE (default 500), GIT_SHA as today.
> 3. Three migration runners (schema, data, indexes) with their own advisory lock keys and journals (Drizzle's own; drizzle.data_migrations; drizzle.index_migrations), exactly as ADR-0007 and architecture.md describe: the schema step on one dedicated connection, statement_timeout = the step's limit, pg_advisory_lock, then lock_timeout = 5s, Drizzle's migrator; on the limit, pg_cancel_backend from a second connection, close, throw. Data and index runners: try-lock, skip if held; data = one SQL statement per file with LIMIT $1 in a subquery, repeated with one commit per batch until it changes no rows; indexes = one CREATE INDEX CONCURRENTLY per file outside a transaction, looked up only after taking the lock (valid and not journaled -> record; invalid -> DROP INDEX CONCURRENTLY and rebuild). Empty migrations/data/ and migrations/indexes/ folders (keep them with .gitkeep). Place the code where the layering rules allow; if they don't, ask.
> 4. Start sequence in src/app/main.ts: with STORAGE=postgres, schema step (60 s limit), then buildApp and listen on HOST:PORT, then data and index migrations in the background (failures logged, server keeps running); on schema failure log and exit with code 1. STORAGE=memory: no migrations. buildApp never migrates.
> 5. GET /ready per docs/api.md: 200 while the database is reachable, 503 with the FR-9 error body otherwise; with STORAGE=memory it returns 200. /ready and /health requests are not logged.
> 6. db:migrate runs schema, data, indexes in order and waits. db:seed refuses without --yes and prints the target host and database; scripts/test-all.mjs passes --yes.
> 7. Dockerfile (multi-stage, Node 26 to match .nvmrc, production dependencies only, non-root user): ARG GIT_SHA -> ENV GIT_SHA, ENV HOST=0.0.0.0, LABEL org.opencontainers.image.source=https://github.com/Fererra/Node, copies dist/ and migrations/, CMD node dist/app/main.js. Add .dockerignore.
> 8. .github/workflows/ci.yml per standards/checks.md: the job id stays check (it is the required status); commitlint on PR commits from base to head (fetch-depth: 0); image and deploy only on push to main; top-level permissions contents: read, packages: write only on image; workflow-level concurrency per ref, cancel-in-progress only for pull requests. deploy: POST the secret RENDER_DEPLOY_HOOK_URL with the image URL, then poll ${STAGING_URL}/version (a repository variable, not a secret) until it equals the short SHA, up to 15 minutes. No database URL other than the local one from .env.example; no SSH.
> 9. Tests: AC-10 and AC-12 as integration tests on temporary databases (CREATE DATABASE, always DROP DATABASE ... WITH (FORCE)); /ready for both storages; seed refusing without --yes; test data/index migration files live under the test folder and are passed to the runners as a folder path. Coverage thresholds and mutation score must still pass.
>
> Rules: conventional commits, one logical step per commit, run make test before each commit that touches code; build and run the image locally against Compose Postgres and check /ready and /version; don't push, don't open a PR, don't touch staging. At the end, list what you did, what you couldn't check locally, and anything in the docs you think is wrong.

## Answer

PR 1's infrastructure is done in 9 commits on `lab4-cicd`, nothing pushed. The full suite passes, the mutation score is 86.21 % (break threshold 80 %), and I didn't change any docs. The image ran against Compose Postgres: `/ready` returned 200 and `/version` returned the commit's SHA.

`make` isn't installed on this machine, so before each code commit I ran `npm run test:all`, which is all the `test` target calls.

### What I did

1. **`refactor(db)`**: moved `drizzle/` to `migrations/schema/` with the files and journal unchanged, and updated `drizzle.config.ts`, the migrator path and `.prettierignore`. Running `db:migrate` on the existing dev database applied nothing: still 2 journal rows.
2. **`feat(config)`**: `HOST` (default `127.0.0.1`), `PORT` (checked, default 3000) and `DATA_MIGRATION_BATCH_SIZE` (default 500). `GIT_SHA` works as before.
3. **`feat(db)`**: the three runners in `src/shared/db/migrations/`, which the layering rules allow (it's the only place `pg` is permitted).
   - Each has its own lock key, journal and connection name.
   - Empty `migrations/data/` and `migrations/indexes/` folders are kept with `.gitkeep`.
   - `db:migrate` and the test setup now run all three in order.
   - Integration tests on temporary databases cover AC-10 and AC-12. The test migration files are in `test/migrations/`.
4. **`fix(db)`**: `statement_timeout` equals the limit, so the server sometimes cancels the query a few ms before the runner's timer fires. That case now also throws the limit error. I found it through a flaky test run; it then passed 5 runs in a row.
5. **`feat(app)`**: the start sequence in `main.ts`. A schema failure exits with code 1. A data failure doesn't stop the index step; the docs don't say either way.
6. **`feat(app)`**: `GET /ready` returns 200, or 503 with the FR-9 error body. `/health` and `/ready` are not logged.
7. **`feat(cli)`**: `db:seed` prints the host and database (never the password) and refuses to run without `--yes`. `test-all.mjs` passes `--yes`.
8. **`build(docker)`**: the Dockerfile and `.dockerignore`. The image has no `.env` and runs as the `node` user.
9. **`ci`**: the workflow, as specified in your item 8. actionlint finds no problems.

Two choices you might not expect:

- **pino is now a direct dependency (10.4.0).** The schema step has to log before `buildApp` exists, so `main.ts` creates the logger and passes it to `buildApp`. pino was already installed as Fastify's logger. If you'd rather not add it, the fallback is to call `buildApp` before the schema step, which behaves the same but isn't the order the docs give.
- **Extra test for the cancel.** The AC-12 schema test passes even with `pg_cancel_backend` removed, because `statement_timeout` ends the lock wait at the same moment. So I added a test where the limit hits during a slow migration. It fails without the cancel and passes with it.

### What I couldn't check locally

- **The `--network host` run from the `image` job.** On Docker Desktop that mode attaches to Docker's VM, not Windows. The container reached Postgres and logged that it was listening, but I couldn't reach it. I checked the same image with a published port instead: `/ready` 200, `/version` = SHA, 503 with Postgres stopped.
- **The workflow on GitHub**: the commitlint range on a real PR, logging in to and pushing to GHCR, and `GITHUB_TOKEN`'s package permissions. I dry-ran the `/ready`/`/version` check and the staging poll in bash against the local container, and that went as expected. `jq` isn't installed here, so I used a small Node stand-in for it.
- **Render**: the deploy hook, including whether `imgURL` is accepted on POST, plus staging, AC-3 to AC-9 and AC-11, as agreed.

### What in the docs looks wrong

- **README "Getting started"** still says `npm run db:seed`, which now refuses to run. It should be `npm run db:seed -- --yes`. It also lists deployment as "not included".
- **`architecture.md` Rules** say `src/shared/db/` holds "the migration runner" (one). There are now three runners plus `runAllMigrations`.
- **ADR-0007 / architecture.md** say `statement_timeout` is "the step's limit". Because it's the same value as the step's limit, it fires at the same time as the runner's timer, so for a lock wait the cancel almost never matters. The cancel only matters when the limit hits during a later statement. Worth one sentence in the ADR, or AC-12 only checks the backstop.
- **`checks.md`** says CI runs `make test`, but on Windows only `npm run test:all` works. A one-line note might help.

## Review round 1

### My answers

> Review of PR 1, my decisions:
>
> 1. pino as a direct dependency: accepted.
> 2. A failed data step doesn't stop the index step: accepted, now in ADR-0007.
> 3. statement_timeout: set it to the step's limit plus 5 s, so the runner's cancel always fires first and statement_timeout is only the backstop. Keep the fix(db) handling. The AC-12 lock-wait test should now fail without pg_cancel_backend; check that, and keep your slow-migration test.
> 4. The image job also runs on pull requests: build, start against Compose Postgres, check /ready and /version; log in to GHCR and push only on push to main. deploy stays main only.
> 5. Check the deploy step: imgURL must be URL-encoded and appended to the hook URL (which already has ?key=) with &imgURL=; its host, repository and name must match the service's image ghcr.io/fererra/node. The poll uses the repository variable STAGING_URL.
>
> I updated and committed the docs myself (spec FR-3 and AC-11, ADR-0006, ADR-0007, architecture.md Rules and Migrations, checks.md, README); don't change them. Commit the code changes as separate conventional commits, run npm run test:all before each, don't push. Report what changed.

### Answer

I made three code changes for your decisions, each as its own commit with `npm run test:all` passing first. Nothing is pushed and I didn't touch your docs. Items 1 and 2 needed no code changes: pino is already a dependency, and a failed data step already doesn't stop the index step.

#### Item 3: `fix(db)` `279cb62`

- **Change:** `statement_timeout` is now the step's limit plus 5 s. The 5 s is a named constant in `src/shared/db/migrations/schema.ts`.
- **Kept:** the handling that turns a cancelled query (SQLSTATE `57014`) into the limit error, with its comment updated. It now only matters if the runner's timer is held up for more than 5 s.
- **Lock-wait test:** it now expects the session to be gone within 1 s of the limit. Without the cancel, `statement_timeout` would end it at about 7 s.
- **Your requested check:** with `pg_cancel_backend` disabled, both the lock-wait test and the slow-migration test fail ("timed out waiting for the schema session to end"). With it, they pass, 3 of 3 runs. The source is restored.

#### Item 4: `ci` `f7100b6`

- **Change:** the `image` job runs on every PR and every push. The GHCR login and push step only runs on a push to `main`, and `deploy` is still `main` only.
- **On a PR, the image is the merge commit:** GitHub checks out the merge commit, so the image and the `/version` check use that commit's SHA, not the PR head's. That's fine for a check, and nothing from a PR is pushed.
- **`packages: write` is still granted on PR runs:** permissions are per job and can't depend on the event. Only the push step uses it, and that step is skipped on PRs; on PRs from forks GitHub makes the token read-only anyway. If you want no write permission on PR runs at all, the push would have to move to a separate job that runs only on `main`.

#### Item 5: `ci` `b087a5b`

- **Change:** the image is always appended as `&imgURL=<URL-encoded image>`.
- **New checks:** the job fails with a clear error if the hook URL has no `?key=`, or if the image isn't `ghcr.io/fererra/node:<tag>`. The image name is now one workflow variable, `IMAGE_NAME`, used by both the `image` job and this step. Neither error prints the hook URL.
- **Dry run:** I ran the step with the real `jq`, against a local server standing in for Render. It received `POST /deploy/srv-abc?key=k123&imgURL=ghcr.io%2Ffererra%2Fnode%3Aa9b3937`. A missing key, a wrong image and an unset secret each fail.
- **The poll** already read `vars.STAGING_URL`, so it is unchanged.

actionlint (with shellcheck) finds no problems in the workflow. What's still unchecked: the workflow on GitHub, Render actually accepting the hook, and `--network host`, which I can't test with Docker Desktop on Windows.
