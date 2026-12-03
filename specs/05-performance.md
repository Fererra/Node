# 05 — Bottlenecks from real measurements, the weakest module as a library

## Problem

The service works and is deployed, but nobody knows how it behaves under load: which requests get slow first, whether the time goes to our code, to the database or to waiting, and which module would break first. Module boundaries are checked by dependency-cruiser, but every module still constructs its own infrastructure inside the app.

## Goal

Measure the running service under a typical load with a reproducible baseline (percentiles, repeats, CPU vs waiting, memory, query plans), find the bottlenecks and the weakest module from those numbers, and move that module into a separate library whose dependencies come in through DI and whose public contract is typed. Then measure again with the same command.

## Scope note: front end

The service is an HTTP API without a user interface, so Lighthouse, PageSpeed and web-vitals are not applicable. Client-side latency is covered by the load test, which measures every request from outside the process.

## Load model

### Data

Generated into a separate database, deterministic (fixed random seed), so every run starts from the same data:

| Entity    | Count                                                                |
| --------- | -------------------------------------------------------------------- |
| halls     | 10, 150 seats each (1 500 seats)                                     |
| showtimes | 5 per hall per day, 30 days ahead (1 500)                            |
| movies    | 40                                                                   |
| users     | 20 000                                                               |
| bookings  | 100 000, about 15 % cancelled, spread over past and future showtimes |

### Scenarios

- Typical (the baseline). Each virtual user repeats a visit with think time between steps. Per 100 requests: 25 × `GET /movies`, 25 × `GET /movies/:id/showtimes`, 35 × `GET /showtimes/:id/seats`, 8 × `POST /bookings`, 5 × `GET /me/bookings`, 2 × `POST /bookings/:id/cancel`. Users and showtimes are picked at random from the generated data.
- Steps: 10, 50 and 100 virtual users, 2 minutes each, after a 30-second warm-up that is not counted. Three repeats.
- Premiere (peak). 100 virtual users book seats of the same showtime at once. `409 SEAT_TAKEN` is an expected answer here, not an error.
- Staging control run. The typical mix without writes (no bookings, no cancellations), 10 virtual users for 1 minute, against the public staging URL. Its purpose is to compare the local numbers with the real deployed system, not to load it.

### Targets

At 50 virtual users of the typical scenario: p95 < 200 ms for reads, p95 < 500 ms for `POST /bookings`, no `5xx`. `409` in the premiere scenario doesn't count as an error.

## Functional requirements

- FR-1: `npm run perf:data -- --yes` fills the database in `PERF_DATABASE_URL` with the data above. It refuses without `--yes`, prints the target host and database, and refuses if `PERF_DATABASE_URL` names the same database as `DATABASE_URL`, `TEST_DATABASE_URL` or `E2E_DATABASE_URL`.
- FR-2: The scenarios are k6 scripts in `perf/`. k6 runs in Docker, so nothing has to be installed locally.
- FR-3: `make load` (= `npm run perf:load`) builds the image, starts it against the perf database with 1 CPU and 512 MB, runs the typical scenario three times and the premiere scenario once, and writes a report: for every endpoint and step p50, p95, p99, max, requests per second and error rate; for every metric the median of the three repeats and the spread (min–max); the `/version` of the measured instance; the machine, Node and PostgreSQL versions and the limits.
- FR-4: `make profile` (= `npm run perf:profile`) runs the typical scenario at 50 virtual users against the app started with a CPU profiler and writes: a CPU profile and the top functions by self time; process CPU time against wall time; event loop delay (p50, p99, max); time requests wait for a database connection; RSS and heap over the run.
- FR-5: `npm run perf:explain` runs `EXPLAIN (ANALYZE, BUFFERS)` on the perf database for the queries behind each endpoint of the scenario and writes the plans, the indexes used, rows estimated against rows returned, and execution times.
- FR-6: `make load TARGET=staging` runs the staging control run and records the staging `/version`.
- FR-7: The bottleneck analysis in `docs/perf/README.md` ranks the top 3 bottlenecks with the numbers behind them and names the weakest module by its share of slow requests (p95/p99), CPU time, database time and errors under the premiere scenario.
- FR-8: The weakest module moves into its own package in `packages/` (npm workspaces): its own `package.json` with `exports`, its own build with type declarations and its own tests. Everything it needs from outside — storage, transactions, clock, logger, other modules — comes in through interfaces it declares, passed to its factory. The app provides the implementations (Drizzle, in-memory, Fastify routes) and wires them in.
- FR-9: After the move, `make load` and `make profile` run again with the same data and scenarios, and the report compares them with the baseline.

## Non-functional requirements

- NFR-1: Reproducible: the same image, the same limits, the same data (fixed seed), the same scenarios and repeats; a run on another machine gives the same shape of results, though not the same numbers.
- NFR-2: Measurement hygiene: warm-up not counted; k6 and the app on the same machine, with that noted in the report; nothing else heavy running during a measurement.
- NFR-3: The library imports nothing from the app, from other modules' implementations, from `drizzle-orm`, `pg` or `fastify`. dependency-cruiser enforces it, and the rule fails on a violation.
- NFR-4: The public contract of the library is typed: exported interfaces and types only, no `any`, declarations built from TypeScript. Behaviour doesn't change: `make test` stays green, including E2E.
- NFR-5: The staging control run is read-only and small, so it neither changes staging data nor loads the free instance.
- NFR-6: Reports and summaries are committed in `docs/perf/`; raw k6 output and CPU profiles larger than a few megabytes are not.

## Design

Measurement tooling: ADR-0008. Module boundary and DI: ADR-0009, written after the baseline, from its numbers.

## Acceptance criteria

- AC-1 (covers FR-1): the perf database holds the counts from "Data", and a second run of the generator gives the same data — check: row counts and a checksum of one table in the report.
- AC-2 (covers FR-2, FR-3, NFR-1): `make load` produces a baseline report with percentiles per endpoint and step, three repeats, the spread and `/version` — check: `docs/perf/baseline/`.
- AC-3 (covers FR-4): the profile shows where CPU time goes, CPU against waiting, event loop delay, connection wait and memory over the run — check: `docs/perf/baseline/profile.md`.
- AC-4 (covers FR-5): every query of the scenario has a plan with actual rows and time, and missing or unused indexes are named — check: `docs/perf/baseline/explain.md`.
- AC-5 (covers FR-6, NFR-5): the staging control run has percentiles and the staging `/version`, and staging data is unchanged — check: report, row counts before and after.
- AC-6 (covers FR-7): the top 3 bottlenecks are each backed by a number from AC-2…AC-5, and the choice of the module follows from them — check: `docs/perf/README.md`.
- AC-7 (covers FR-8, NFR-3): the module is a package with its own build, types and tests; a test commit importing `drizzle-orm` or the app into the package fails `deps:check` — check: package, CI run link.
- AC-8 (covers FR-8, NFR-4): the app works as before — check: `make test` green, the same E2E tests.
- AC-9 (covers FR-9): the after report uses the same command and data, and compares every metric with the baseline; no metric is worse beyond the baseline spread — check: `docs/perf/after/`, comparison table.
- AC-10 (covers the front-end scope note): the spec and the defense say why Lighthouse is not applicable.

## Out of scope

- A front end, and Lighthouse / PageSpeed / web-vitals (see the scope note).
- Load tests against prod (there is no prod) and heavy load against the free staging instance.
- Horizontal scaling, caching layers and changing the database.
- Publishing the library to a registry: it is a workspace package in this repository.

## Open questions

- none
