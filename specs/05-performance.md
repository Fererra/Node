# 05 — Bottlenecks from real measurements, the weakest module as a library

## Problem

The service works and is deployed, but nobody knows how it behaves under load: which requests get slow first, whether the time goes to our code, to the database or to waiting, and which module would break first. Module boundaries are checked by dependency-cruiser, but each module still picks its own Drizzle or in-memory implementation in its `index.ts`; the app only passes `storage`.

## Goal

Measure the running service under a typical load with a reproducible baseline (percentiles, repeats and spread, CPU against waiting, memory, query plans), find the bottlenecks and the weakest module from those numbers, move that module into a separate library whose dependencies come in through DI and whose public contract is typed, fix and protect the top bottleneck, and measure again with the same command.

## Scope note: front end

The service is an HTTP API without a user interface, so Lighthouse, PageSpeed and web-vitals are not applicable: there is no page to measure. Client-side latency is covered by the load test, which measures every request from outside the process.

## Load model

### Data

`perf:data` generates the data into a template database, with dates relative to the moment it runs and a fixed random seed for everything else:

| Entity           | Count                                                                                                                                                                                                                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| halls            | 10, 150 seats each (1 500 seats)                                                                                                                                                                                                                                                            |
| showtimes        | 5 per hall per day, 30 days back and 30 days ahead (3 000: 1 500 past, 1 500 future)                                                                                                                                                                                                        |
| movies           | 40                                                                                                                                                                                                                                                                                          |
| users            | 20 000; 10 % of them make half of the bookings                                                                                                                                                                                                                                              |
| bookings         | 100 000, half on past and half on future showtimes; about 15 % cancelled; 1–4 seats each (30 / 45 / 15 / 10 %, about 2 on average); `created_at` before the showtime starts; for cancelled ones `cancelled_at` between `created_at` and the start; at most 90 % of a showtime's seats taken |
| idempotency keys | one per booking (100 000)                                                                                                                                                                                                                                                                   |
| premieres        | 5 extra future showtimes with no bookings (3 005 showtimes in total), for the premiere scenario                                                                                                                                                                                             |

About 39 % of all seat slots end up taken (cancelled bookings hold no seats). The template has all three kinds of migrations applied (schema, data, indexes) before it is filled, so the app has nothing to build in the background during a measurement.

### Scenarios

- Typical (the baseline). Each virtual user repeats a visit, with a pause of 1 ± 0.5 s between requests: `GET /movies` -> `GET /movies/:id/showtimes` for a random movie -> `GET /showtimes/:id/seats` for 1–2 random future showtimes -> with probability 0.32 `POST /bookings` of 1–2 free seats from the last seat map; with probability 0.2 `GET /me/bookings`, and in 40 % of those `POST /bookings/:id/cancel` of one of the user's own `RESERVED` future bookings. Users are picked at random from the generated ones; every `POST` has its own `Idempotency-Key`. This gives about 24 / 24 / 37 / 8 / 5 / 2 % of requests for the six endpoints; the report records the actual mix.
- Steps: 10, 50 and 100 virtual users, one k6 run each: 30 seconds of warm-up that is not counted, then 2 measured minutes. Three repeats of all three steps.
- Premiere (peak). 100 virtual users on the 5 premiere showtimes: each gets the seat map of the current premiere and books 2 random free seats from it; when it is sold out, the virtual users move on to the next one. The run ends when all 5 are sold out, or after 60 seconds. Three repeats.
- Capture visit (for `perf:explain` only). One fixed visit that calls each of the six endpoints once, including a booking and its cancellation.
- Staging control run. The typical visit without writes (no bookings, no cancellations), 10 virtual users for 1 minute, against the public staging URL. Movies and showtimes come from the API; `/me/bookings` uses the seed users. The first request wakes the service up and is not counted.

### Expected statuses

| Endpoint                                                                                   | Typical                                                                                                                | Premiere                |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `GET /movies`, `GET /movies/:id/showtimes`, `GET /showtimes/:id/seats`, `GET /me/bookings` | `200`                                                                                                                  | `200`                   |
| `POST /bookings`                                                                           | `201`; `409 SEAT_TAKEN` (two users picked the same seat); `422 SHOWTIME_STARTED` (the showtime started during the run) | `201`, `409 SEAT_TAKEN` |
| `POST /bookings/:id/cancel`                                                                | `200`; `422 SHOWTIME_STARTED`                                                                                          | —                       |

Any other status, and every `5xx`, is unexpected.

### Targets

At 50 virtual users of the typical scenario: p95 < 200 ms for reads and < 500 ms for `POST /bookings`; no unexpected statuses. The targets are reference values: the report marks each one as met or not, and the baseline is allowed to miss them.

### Tolerance

Wherever two runs are compared, "the tolerance" of a metric is `max(the baseline spread in ms, 10 % of the baseline median)`, where the spread and the median come from the same scenario and step as the compared metric (for example, the three premiere runs for a premiere metric).

## Functional requirements

- FR-1: `npm run perf:data -- --yes` creates the template database `cinema_perf_template` on the server of `PERF_DATABASE_URL`, applies all three kinds of migrations to it, fills it, and recreates `PERF_DATABASE_URL`'s database from it. It refuses without `--yes`, prints the target host and database, and refuses if `PERF_DATABASE_URL` names the same database as `DATABASE_URL`, `TEST_DATABASE_URL` or `E2E_DATABASE_URL`. `PERF_DATABASE_URL` is in `.env.example` and points to the perf PostgreSQL on host port 55433.
- FR-2: The scenarios are k6 scripts in `perf/`. k6 runs from a pinned `grafana/k6` image, so nothing has to be installed locally.
- FR-3: `make load` (= `npm run perf:load`) builds the image with the short SHA, with `-dirty` if the tree has changes, both as the image tag and as `GIT_SHA` (so `/version` shows it). A Compose profile `perf` runs three services on one network: the app (1 CPU, 512 MB, database at `postgres-perf:5432`), its own PostgreSQL (2 CPU, 1 GB, host port 55433) and k6. `make load` runs `perf:data`, with its consent implied (no separate `--yes`), then three repeats of the three steps and three premiere runs. Before each repeat and each premiere run it stops the app, recreates the perf database from the template (`DROP DATABASE … WITH (FORCE)`), starts the app and waits for `/ready`. The pool size comes from `DB_POOL_MAX` (default 10, as now), covered by a test in `config.test.ts`. It writes a report: for every endpoint and step p50, p95, p99, max, requests per second and the share of unexpected statuses; the median of the three repeats and the spread (min–max); a met / not met column for every target; for the premiere runs the counts of `201` and `409`, the latency of each with its median and spread over the three runs, and the time until each showtime sold out; the `/version` of the measured instance; the machine, host CPU load before and during each run, the Node, PostgreSQL and k6 versions, the container limits, the PostgreSQL settings and the pool size. It fails only if a run itself breaks (a k6 error, more than 1 % unexpected statuses) or, once the fix is in, if the threshold protecting the fixed bottleneck is not met (FR-10).
- FR-4: `make profile` (= `npm run perf:profile`) runs the 50-user step of the typical scenario against the same image with the same limits, started with `--cpu-prof` into a mounted directory writable by the `node` user and a preload (`--import`) mounted under `/app/perf`. `npm run perf:profile -- --scenario=premiere` does the same for one premiere run, as a diagnostic of the peak, and writes `profile-premiere.md` next to `profile.md`. The preload records connection wait time (by timing `pool.connect`), the pool's waiting count, event loop delay, process CPU time, memory, and the time of every statement at `Client.query`. A query is attributed to the module that owns the first table after `FROM`, `INTO`, `UPDATE` or `DELETE FROM` (by `src/shared/db/schema/<module>.ts`); because a module's infrastructure may use only its own schema (the `infrastructure-only-own-schema` rule), that is the module whose repository sent it. Transaction-control statements (`BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`) have no table: they count for the module of the first other statement after `BEGIN` on the same connection — the module whose service opened the transaction — or, if there is none, for a separate "transaction control" bucket; the summary shows `COMMIT` time on its own line. The output: the CPU profile and a summary with the top functions by self time grouped by module (by file path), CPU time and database time per module per request, process CPU time against wall time, event loop delay (p50, p99, max), connection wait (p50, p95, max), RSS and heap over the run. The production code is not changed for this. The profiler and the preload add overhead, so the latencies of a profile run are not compared with `make load`.
- FR-5: `npm run perf:explain` runs the capture visit with the same preload, which wraps `pg.Client.prototype.query` and records each query with its values. It then recreates the perf database from the template, and replays the captured queries in their original order inside one transaction, each as `EXPLAIN (ANALYZE, BUFFERS)`, rolled back at the end, so the cancellation sees the booking the visit created. Transaction-control statements of the visit (`BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`) are skipped, so the replay stays inside its own transaction. It writes the plans, the indexes used, estimated against actual rows, and execution times, naming missing or unused indexes.
- FR-6: `npm run perf:load -- --target=staging` (= `make load TARGET=staging`) runs the staging control run against `STAGING_URL` (from the environment or `.env`) and records the staging `/version`. The staging seed must have future showtimes, so that the seat map is part of the run; if it has none, the seed is reloaded from my machine before the run (`db:seed`). The report doesn't describe the local environment (Compose, limits) for this run.
- FR-7: `docs/perf/README.md` ranks the top 3 bottlenecks with the numbers behind them and chooses the weakest module by this rule:
  - an endpoint belongs to the module whose routes define it; CPU time and database time per module come from `make profile` (FR-4);
  - criteria, per module: p95 against the target over its endpoints (only for modules with routes), database time per request of the scenario, CPU time per request of the scenario;
  - a criterion a module can't have is skipped; the weakest module is the worst on most of the criteria it has; a tie is decided by database plus CPU time per request;
  - the premiere runs are evidence for the conclusion, not a criterion, because only one module serves them.
- FR-8: The weakest module moves into its own package in `packages/` (npm workspaces): its own `package.json` with `exports`, its own build with type declarations and its own tests.
  - Everything it needs from outside — storage, transactions, clock, logger, other modules — comes in through interfaces it declares, passed to its factory. The app's existing implementations satisfy them structurally.
  - The current user is passed explicitly, as an argument of the service's methods; the request context stays in the app.
  - Its errors are its own classes with a `code` of type `ErrorCode`; the app's error handler maps errors by `code`, and only codes in `ErrorCode` (the list from `docs/api.md`), so codes of `pg` or Node errors are not mistaken for ours.
  - `src/shared/kernel` moves entirely into `packages/kernel`, a package with no dependencies and no state, together with `ErrorCode`; every module imports it from there, and the `shared-kernel-*` rules are rewritten for it.
  - The app provides the implementations (Drizzle, in-memory, Fastify routes) and wires them in. Only this module changes this way; the other modules keep choosing their implementation in their `index.ts`.
- FR-9: The tooling follows the packages:
  - each package's `exports` has a `"source"` condition pointing to its TypeScript sources and a `"default"` one pointing to `dist`; tsconfig (`customConditions`), Vitest, dependency-cruiser (`conditionNames`) and Stryker resolve `"source"`, so `typecheck`, `deps:check` and the tests work on a clean checkout before anything is built;
  - the app's build config (`tsconfig.build.json`) resets `customConditions` to `[]`, so it compiles against the packages' declarations and doesn't pull their sources into the app's `dist`;
  - the packages are built before the app: in `npm run build` (and so in `check` and before the E2E step of `test-all`, which runs `dist` and resolves `"default"`) and in the Dockerfile's build stage;
  - `deps:check` scans `src` and `packages` with rules for them;
  - the Dockerfile's runtime stage contains each package's `dist` and `package.json`;
  - the coverage thresholds and Stryker cover the packages' files at their new paths; Stryker runs in place, because from a sandbox copy the linked packages would resolve to the unmutated files.
- FR-10: The top bottleneck is fixed, wherever it lies (in the module, in its queries or in shared configuration such as the pool size), and protected against coming back:
  - a threshold on the affected endpoint in the scenario and step where the bottleneck shows (the 50-user step of the typical scenario, or the premiere runs): the median p95 over the three repeats or runs must be below the baseline median p95 minus the tolerance; the report script checks it, and `make load` fails if it is not met;
  - a test that fails if the cause returns (for example the query plan, the number of queries or the setting).
  - The threshold is added together with the fix, after the after-move run, so the baseline and the after-move run are measured without it.
  - If the top bottleneck lies outside the module, the module's own worst point is fixed too when it's cheap. The second and third are fixed if cheap, otherwise described as future work.
- FR-11: `make load` and `make profile` run twice more with the same data model and scenarios: after the move (before the fix) and after the fix. The reports compare each with the baseline.
- FR-12: `docs/DEFENSE-LAB5.md` covers the scenarios, the baseline, the top 3, the choice of the module, the boundary and the DI design, the fix and its protection, the move and the fix measured separately against the baseline, and why the front end is not applicable.

## Non-functional requirements

- NFR-1: Reproducible: the same image, limits, data model, scenarios and repeats. A run on another machine gives different numbers but the same shape: the same top 3 endpoints by p95 at 50 virtual users in every repeat; endpoints whose p95 values are within each other's spread count as tied.
- NFR-2: Measurement hygiene: warm-up not counted; k6 and the app on the same machine, noted in the report; host CPU load recorded before and during each run.
- NFR-3: The packages import nothing from `src/` (including `src/shared`), from `drizzle-orm`, `pg` or `fastify`; the module's package may import only `packages/kernel` and Node built-ins (`node:*`); `packages/kernel` imports nothing but Node built-ins. dependency-cruiser enforces it, and a violation fails `deps:check`.
- NFR-4: The public API of the module's package is typed (factory, error classes, interfaces, types) and has no `any`; declarations are built from TypeScript. Behaviour doesn't change: `make test` stays green, including E2E, and the image builds and passes `/ready` in CI.
- NFR-5: The staging control run is read-only and small, so it neither changes staging data nor loads the free instance. A seed reload before it (FR-6) is a separate step from my machine, not part of the run.
- NFR-6: Reports and summaries are committed in `docs/perf/`; raw k6 output and CPU profiles are not (they are in `.gitignore`).

## Design

Measurement tooling: ADR-0008. Module boundary and DI: ADR-0009, written after the baseline, from its numbers.

## Acceptance criteria

- AC-1 (covers FR-1): the perf database holds the counts from "Data" with all three kinds of migrations applied, and two runs of the generator give the same data apart from dates — check: row counts, seats per booking, occupancy, the past/future split and a checksum without dates in the report.
- AC-2 (covers FR-2, FR-3, NFR-1, NFR-2): `make load` on a clean tree produces a baseline report with percentiles per endpoint and step, three repeats, the spread, the targets met or not, the premiere numbers, `/version` and the environment; the top 3 endpoints by p95 at 50 virtual users are the same in every repeat (ties within the spread allowed) — check: `docs/perf/baseline/`.
- AC-3 (covers FR-4): the profiles of the typical 50-user step and of a premiere run show where CPU time goes by module, CPU and database time per module per request (database time attributed by table ownership, transaction control by transaction or in its own bucket, `COMMIT` time on its own line), CPU against waiting, event loop delay, connection wait and memory over the run — check: `docs/perf/baseline/profile.md`, `docs/perf/baseline/profile-premiere.md`.
- AC-4 (covers FR-5): every query of the capture visit has a plan with actual rows and time, replayed in order in one rolled-back transaction without the visit's own transaction-control statements, and missing or unused indexes are named — check: `docs/perf/baseline/explain.md`.
- AC-5 (covers FR-6, NFR-5): the staging control run includes the seat map, has percentiles and the staging `/version`; only `GET` requests were sent, and staging row counts are the same before and after the run — check: report, k6 summary, row counts from my machine.
- AC-6 (covers FR-7): the top 3 bottlenecks are each backed by numbers from AC-2…AC-5, and the module is chosen by the rule in FR-7 — check: `docs/perf/README.md`.
- AC-7 (covers FR-8, FR-9, NFR-3): the module is a package with its own build, types and tests, its ports declared in it, the current user passed explicitly and its errors mapped by `code`; `packages/kernel` holds the former `src/shared/kernel` and `ErrorCode`; a test commit importing `drizzle-orm` or anything from `src/` into the module's package fails `deps:check` — check: the packages, CI run link.
- AC-8 (covers FR-8, FR-9, NFR-4): the app works as before — check: `make test` green on a clean checkout with the same E2E tests, the coverage thresholds met for the packages, the `image` job green.
- AC-9 (covers FR-10, FR-11): both after reports come from a clean tree with the same command and data model; after the move, for every endpoint at 50 virtual users the median p50, p95 and requests per second, and the premiere's median p95 of `POST /bookings`, are not worse than the baseline by more than the tolerance; after the fix, the same holds, the fixed bottleneck's median p95 in the scenario where it shows is better than the baseline by more than the tolerance, and its threshold and test are in place — check: `docs/perf/after-move/`, `docs/perf/after-fix/`, comparison tables, the test.
- AC-10 (covers FR-7, FR-11): the audit in `docs/perf/README.md` compares every conclusion with the after numbers and says whether each was confirmed — check: `docs/perf/README.md`.
- AC-11 (covers Design): ADR-0009 describes the module boundary, the ports and the DI wiring, and cites the numbers that chose the module — check: `adr/0009-…md`.
- AC-12 (covers FR-12, the scope note): `docs/DEFENSE-LAB5.md` covers everything in FR-12, including why the front end is not applicable — check: the file.
- AC-13 (covers NFR-6): raw k6 output and CPU profiles are ignored by git; only summaries are committed — check: `.gitignore`, `docs/perf/`.

## Out of scope

- A front end, and Lighthouse / PageSpeed / web-vitals (see the scope note).
- Load tests against prod (there is no prod) and heavy load against the free staging instance.
- Moving modules other than the weakest one to DI from the app.
- Horizontal scaling, caching layers and changing the database.
- Publishing the packages to a registry: they are workspace packages in this repository.

## Open questions

- none
