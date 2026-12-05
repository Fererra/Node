# Checks

| Check                                    | Tool                                                                                   | pre-commit   | commit-msg | pre-push | CI (`make test`) | By hand (`make mutation`) |
| ---------------------------------------- | -------------------------------------------------------------------------------------- | ------------ | ---------- | -------- | ---------------- | ------------------------- |
| format (code and Markdown)               | `prettier --check`                                                                     | staged files |            |          | ✓                |                           |
| lint                                     | ESLint + typescript-eslint, `--max-warnings 0`; no `try` in `http`, `application`      | staged files |            |          | ✓                |                           |
| commit message                           | commitlint, `@commitlint/config-conventional`                                          |              | ✓          |          | ✓ (PR commits)   |                           |
| types                                    | `tsc --noEmit` (strict)                                                                |              |            | ✓        | ✓                |                           |
| module boundaries                        | dependency-cruiser on `src` and `packages`, rules from `docs/architecture.md#rules`    |              |            | ✓        | ✓                |                           |
| unit, smoke and in-memory app tests      | Vitest + `fastify.inject`, `STORAGE=memory`                                            |              |            | ✓        | ✓                |                           |
| branch and function coverage             | Vitest V8 coverage, thresholds from spec 03 NFR-1 (unit-only and in-memory runs)       |              |            |          | ✓                |                           |
| scenario and `*.pg.test.ts` (PostgreSQL) | Vitest + `fastify.inject`, `STORAGE=postgres`, `TEST_DATABASE_URL`, Docker Compose     |              |            |          | ✓                |                           |
| E2E                                      | Vitest + `fetch` against a running server, `E2E_DATABASE_URL`, Docker Compose          |              |            |          | ✓                |                           |
| build                                    | the packages (`@cinema/kernel`, `@cinema/bookings`), then `tsc -p tsconfig.build.json` |              |            | ✓        | ✓                |                           |
| mutation testing                         | Stryker (`@stryker-mutator/vitest-runner`), score threshold from spec 03 NFR-2         |              |            |          |                  | ✓                         |

Every hook and target blocks on failure (non-zero exit). Hooks and CI check and fail, they don't auto-fix.

Smoke test: the app starts with in-memory storage and without `DATABASE_URL`; `GET /health` returns `200 { "status": "ok" }`.

## CI and CD (from Lab 4)

| Job      | Runs on                           | Steps                                                                                                                                                                                                                                                                                    | Needs   |
| -------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `check`  | every PR and every push to `main` | `npm ci`, `make test`; on PRs also commitlint on every commit from the base to the head of the PR (merge commits skipped; checkout with `fetch-depth: 0`)                                                                                                                                | —       |
| `image`  | every PR and every push to `main` | build the image with the short `GIT_SHA`; `docker compose up -d --wait postgres`; run the image with `--network host`, `DATABASE_URL` from `.env.example` and `PORT`; check `/ready` = `200` and `/version` = SHA; on `main` only: push `ghcr.io/fererra/node:<sha>` (`packages: write`) | `check` |
| `deploy` | push to `main` only               | call the Render deploy hook (`RENDER_DEPLOY_HOOK_URL` secret) with the URL-encoded image URL as `imgURL`; poll `${STAGING_URL}/version` (a repository variable) until it is the SHA (up to 15 minutes)                                                                                   | `image` |

The workflow has one concurrency group per ref (`${{ github.workflow }}-${{ github.ref }}`), with `cancel-in-progress` only for pull requests: on `main` runs go one after another, so deploys happen in push order.

- `check` and `image` are the required status checks on `main` (a ruleset: PR required, no bypass list, no force push; the repository allows merge commits only).
- No job gets a staging or prod database URL, and no job uses SSH (spec 04 NFR-1, NFR-2). Migrations run inside the image on start (ADR-0007).
- The image is the one that runs on staging; `/version` on staging returns its `<sha>`.
- The Dockerfile sets the `org.opencontainers.image.source` label, so the package is linked to the repository. A new GHCR package starts private; after the first push it is made public once by hand, so Render pulls it without a credential (ADR-0006).

## Test levels

- Unit (`test/unit/` and `packages/bookings/test/domain/`): pure code without I/O. `packages/bookings/src/domain`, `packages/kernel/src` and `src/shared/retry.ts` are covered completely: 100 % branches and functions per file in the unit-only run (`npm run test:unit`). The coverage `include` of this run lists only these files, so files they import don't count.
- In-memory app tests (`src/**/*.test.ts`, `packages/bookings/test/application/`, `scripts/*.test.mjs`, `test/scenarios/*.test.ts` and `test/app/`, all with `STORAGE=memory`): the HTTP app through `fastify.inject`, each test with a new `buildApp`, and the library's service with fakes for its ports; unit tests outside the FR-1 scope may stay in `src/` and run here. Coverage of `packages/bookings/src/application` (≥ 90 % branches in total) comes from this run (`npm run test:coverage`).
- Integration (`test/scenarios/*.test.ts` and `test/pg/*.pg.test.ts` with `STORAGE=postgres`): against a separate test database (`TEST_DATABASE_URL`), never the development one; one file at a time; the database is migrated once per run and reset and reseeded with `buildSeed(now)` before each test. The migration tests (three kinds, advisory locks; spec 04 AC-10, AC-12) instead create their own temporary databases on the server of `TEST_DATABASE_URL` and always drop them with `DROP DATABASE … WITH (FORCE)`; this needs the `CREATEDB` right, which the Compose superuser has. Their migration files are in `test/migrations/`.
- E2E (`test/e2e/*.e2e.test.ts`): a real server process (built `dist/`, `STORAGE=postgres`, port 3100) on its own database (`E2E_DATABASE_URL`), reset and reseeded once per run. Tests use only `fetch` and import nothing from `src/` or `test/support/` (ESLint `no-restricted-imports`); user ids come from `test/e2e/seed-ids.ts`, because fixed seed UUIDs are part of the seed contract, and a test in `test/app/` checks that they match `src/app/seed.ts`. Tests use different seats; only the full-path test reads `GET /me/bookings`, with its own user; so their order doesn't matter.
- Performance tooling (from Lab 5): `scripts/perf/*.test.mjs` are in the `npm test` set (and so in Stryker's); `test/pg/perf-data.pg.test.ts` is in `test:func`. The measurements themselves (`make load`, `make profile`, `perf:explain`) are run by hand, never in CI (spec 05, ADR-0008).
- Packages (from Lab 5): tests, typecheck and dependency-cruiser resolve the packages' `"source"` condition, so they run on a clean checkout before anything is built; the app's build and Node at runtime use `"default"` (`dist`). Vitest's conditions are set once in `vitest.shared.ts`, with Vite's defaults next to `"source"` (spec 05 FR-9).
- Test sets per command: `npm test`, `test:coverage` and Stryker exclude `*.pg.test.ts` and `*.e2e.test.ts`; `test:func` runs `test/scenarios/` and `*.pg.test.ts`; `test:e2e` runs only `*.e2e.test.ts`. Stryker uses `vitest.config.ts`, the `npm test` set.
- Environment: `scripts/test-all.mjs` takes only the database URLs, each from `.env` or, when `.env` or that variable is missing, from `.env.example`, and forces `STORAGE=memory` for the `check` step. The code is built once, by `check`; the E2E step runs the built migrate and seed CLIs directly (seed with `--yes`). For E2E, the server and these CLIs get `DATABASE_URL=$E2E_DATABASE_URL`; the server also gets `PORT=3100` and `STORAGE=postgres`. The run refuses to start if any two of `DATABASE_URL`, `TEST_DATABASE_URL`, `E2E_DATABASE_URL` name the same database; missing databases are created by the script. PostgreSQL stays up after the run.
- Extra rows for size tests come from `test/support/fixtures.ts`, outside `src/`, so dependency-cruiser doesn't check it; neither does it check `packages/*/test/`.
- Mutation testing: Stryker mutates `packages/bookings/src/domain`, `packages/bookings/src/application`, `packages/kernel/src` and `src/shared/retry.ts` and runs the `npm test` set. It runs in place, not in a sandbox copy, because the workspace packages are linked into `node_modules` and from a copy the app's tests would import the original, unmutated package files; so nothing else may run on the checkout during `make mutation`. Reports: `reports/mutation/mutation.html` and `mutation.json`; the report before test fixes (Lab 3) is kept as `before.json`. No `// Stryker disable` comments, no `mutator.excludedMutations` and no ignorers in the Stryker config (`ignorePatterns` for generated folders is allowed). Survivors are classified in `docs/mutation.md`. Mutant ids change between runs, so `before.json` and `mutation.json` are compared by file, location and mutator. `reports/` is in `.prettierignore`; `.stryker-tmp/` and the `stryker-setup-*.js` files an in-place run can leave are in `.gitignore`; all are ignored by ESLint.

Markdown is formatted by Prettier like code. Docs written before the tooling existed are formatted once with `npm run format` in a separate commit. The performance scripts write their summaries through Prettier.

## Why this split

- pre-commit: fast checks on staged files only (lint-staged). It should take a few seconds.
- pre-push: everything that doesn't need a database or Docker.
- CI: `make test`, the same command as locally, with PostgreSQL from Docker Compose; commitlint on PR commits, because the local `commit-msg` hook can be skipped with `--no-verify`; the image check on PRs, so a broken image is caught before merge, not on `main`.
- By hand: `make mutation`, because every mutant reruns the tests and it takes minutes (ADR-0005). The last report is committed.
- By hand: `make load` and `make profile`, because a full run takes about 30 minutes and needs a quiet machine (ADR-0008). Raw output (`perf/out/`, `*.cpuprofile`) is ignored by git; only the summaries in `docs/perf/` are committed.
- CI is the backstop: the ruleset on `main` requires it, with no bypass list, so skipping hooks with `--no-verify` doesn't let bad code into `main`.

## Commands

- `make test` (= `npm run test:all`, `scripts/test-all.mjs`; without `make`, e.g. on Windows, run `npm run test:all`) — after `npm ci`: ensures PostgreSQL in Docker Compose and the test and E2E databases, runs `npm run check` with `STORAGE=memory` (it also builds), `test:func`, then migrates and seeds the E2E database with the built code, starts the server, runs E2E tests and always stops the server; stops at the first failing step; takes each database URL from `.env` or `.env.example`
- `make mutation` (= `npm run mutation`) — Stryker run with the score threshold, in place
- `npm run check` — format, lint, typecheck, deps, `test:unit`, `test:coverage`, build (everything except `test:func` and E2E)
- `npm run check:fast` — what pre-push runs: typecheck, deps, plain `npm test`, build
- `npm run format:check` / `lint` / `typecheck` / `deps:check` / `test` / `build` — individual checks; `build` builds `@cinema/kernel` and `@cinema/bookings` before the app
- `npm run test:unit` — unit tests (`test/unit/` and `packages/bookings/test/domain/`) with the per-file 100 % thresholds for the FR-1 files
- `npm run test:coverage` — all other in-memory tests with the `packages/bookings/src/application` threshold
- `npm run test:func` — tests against the PostgreSQL test database
- `npm run test:e2e` — E2E tests against a running server
- `npm run db:migrate` — apply schema, data and index migrations to the database in `DATABASE_URL`, in that order, and wait for them (tests and local use; the image migrates itself on start)
- `npm run db:seed -- --yes` — load `buildSeed(now)` into the database in `DATABASE_URL` (prints the host and database; refuses without `--yes`); the E2E step of `make test` passes `--yes`; on staging run by hand from my machine with the external URL (it needs `?sslmode=verify-full`) set for that one command (`$env:DATABASE_URL = "…"; npm run db:seed -- --yes; Remove-Item Env:DATABASE_URL`), never stored in `.env`, because `npm start` migrates whatever `DATABASE_URL` points to
- `npm run perf:data -- --yes` — build the perf template database and recreate `PERF_DATABASE_URL`'s database from it (spec 05 FR-1)
- `make load` (= `npm run perf:load`) — the load test and its report (`OUT=<folder>`; `TARGET=staging` for the read-only staging run; `--quick` only to check the tooling, never for a baseline)
- `make profile` (= `npm run perf:profile`) — the CPU profile and the profile summary of the 50-user step; `npm run perf:profile -- --scenario=premiere` profiles one premiere run as a diagnostic of the peak
- `npm run perf:explain` — the query plans of the capture visit
- `docker build --build-arg GIT_SHA=$(git rev-parse --short=7 HEAD) -t cinema .` — build the image locally
- `npm run format` — writes formatting fixes; for manual use only, never in hooks or CI

The `Makefile` only calls npm scripts, so everything also works without `make`.

## Tools

- Hooks: husky + lint-staged
- CI: GitHub Actions; `check` and `image` on every PR and push to `main`, `deploy` on push to `main`; `node-version-file: .nvmrc` (`engines` matches it, e.g. `.nvmrc` = `26`, `engines` = `>=26 <27`)
- Workspaces: npm workspaces for `packages/kernel` and `packages/bookings` (ADR-0009)
- Coverage: Vitest V8 provider
- Mutation testing: Stryker with the Vitest runner and the TypeScript checker, in place
- Load testing: k6 from a pinned `grafana/k6` image, in the Compose profile `perf` (ADR-0008)
- Profiling: Node's `--cpu-prof` and a preload used only by `make profile` and `perf:explain` (ADR-0008)
- Image registry: GitHub Container Registry (GHCR), public package linked to the repository
- Staging: Render web service from the GHCR image, Render Postgres, health check `/ready` (ADR-0006)
