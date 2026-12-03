# ADR-0008: Measuring performance: k6 in Docker, a local baseline, Node's profiler

- Status: accepted
- Date: 2026-12-03

## Context

Lab 5 (spec `specs/05-performance.md`) asks for bottlenecks found from measurements of the running service: a load test with a baseline, p50/p95/p99, repeats and spread, CPU against waiting, memory, and query plans from the database. The numbers decide which module moves into a library, and the same measurement must run again after the move and after the fix, so it has to be repeatable. The service is an HTTP API without a UI. Staging runs on a free Render instance (ADR-0006) that sleeps after 15 minutes and has a fraction of a CPU. I work on Windows; CI runs on Linux.

## Decision Drivers

- Repeatable: the same command, data model and limits give comparable numbers before and after the refactoring.
- Percentiles per endpoint and per load step, and the spread between repeats.
- Shows where time goes: our code, the database driver, serialization, or waiting for a connection, per module.
- Runs the same on Windows and Linux with only Docker and Node.
- No measuring code in the production path; staging is neither damaged nor overloaded.

## Considered Options

### Load generator

- **A1: k6 in Docker.** Scripted scenarios with a visit flow and stages; percentiles per tagged request; JSON summary. Runs from a pinned `grafana/k6` image.
  - Pros: visit flows out of the box; tags per endpoint; nothing to install.
  - Cons: scenarios are JavaScript for k6's runtime, not Node; a second tool next to Vitest.
- **A2: autocannon.** A Node load generator.
  - Pros: npm dependency, same language.
  - Cons: one request pattern per run; a visit flow, steps and repeats would be our own code.

### Where to measure

- **B1: Locally, the production image with CPU and memory limits, against its own PostgreSQL with generated data, plus a small read-only run on staging.**
  - Pros: controlled and repeatable; can be profiled; staging still shows the real deployed system.
  - Cons: local numbers are not staging numbers; k6 and the app share one machine.
- **B2: Staging only.**
  - Pros: the real system.
  - Cons: a free instance with a fraction of a CPU that sleeps gives a large spread; no profiler; heavy load on a free service.

### Profiler

- **C1: Node's built-in `--cpu-prof`, plus a preload (`--import`) that samples event loop delay (`perf_hooks`), process CPU and memory, times waits for a database connection at `pool.connect`, and wraps `pg.Client.prototype.query` to time every statement, attribute it to a module by the table it touches, and record it with its values.**
  - A query belongs to the module that owns the first table after `FROM`, `INTO`, `UPDATE` or `DELETE FROM` (`src/shared/db/schema/<module>.ts`). The `infrastructure-only-own-schema` rule guarantees that this is the module whose repository sent it. Transaction-control statements count for the module of the first other statement after `BEGIN` on the same connection (the module whose service opened the transaction), or for a separate bucket. A stack trace wouldn't work: under load `pg-pool` runs the query from another request's release callback, so the stack belongs to the wrong request; awaited Drizzle builders may also lose the repository frame.
  - Pros: part of Node 26, no dependency in the app; the `.cpuprofile` opens in Chrome DevTools and speedscope; database time per module without changing the production code and without a stack trace per query.
  - Cons: the summary (top functions by module, CPU against wall time) and the preload are our own small scripts; the profiler adds overhead, so profile latencies are not comparable with load runs.
- **C2: clinic.js (doctor, flame).**
  - Pros: ready-made reports and advice.
  - Cons: support for current Node versions is uncertain; no connection-wait timing, query capture or per-module database time either.

### Database analysis

- **D1: `EXPLAIN (ANALYZE, BUFFERS)` of the queries the app actually sends for a fixed visit through all six endpoints, captured with their values by the preload. The database is recreated from the template, then the queries are replayed in their original order inside one transaction that is rolled back at the end, skipping the visit's own `BEGIN` / `COMMIT` / `ROLLBACK` / `SAVEPOINT`, so later writes see the rows earlier ones created and the replay never commits.**
- **D2: `pg_stat_statements` during the load test.** Shows totals across real traffic, but needs the extension enabled in the PostgreSQL image.

## Decision

A1 + B1 + C1 + D1.

- A Compose profile `perf` runs three services on one network: the production image (1 CPU, 512 MB, database at `postgres-perf:5432`), its own PostgreSQL (2 CPU, 1 GB, host port 55433 for the scripts on the host) and k6 (pinned tag). No `--network host`, so it works the same on Docker Desktop for Windows and on Linux.
- `perf:data` builds a template database with all three kinds of migrations applied, dates relative to the run and a fixed seed for everything else. Before each repeat and each premiere run the app is stopped, the perf database is recreated from the template and the app is started again, waiting for `/ready`.
- `make load` runs each step (10, 50, 100 virtual users) as its own k6 run, with 30 s of warm-up and 2 measured minutes, three repeats, and three premiere runs over 5 premiere showtimes. A report script turns the k6 JSON into the report with medians, spreads, targets and the environment, including `/version`, the pool size and the PostgreSQL settings, and checks the threshold of the fixed bottleneck on the median of the three repeats. If the tree has changes, the short SHA gets `-dirty` both in the image tag and in `GIT_SHA`, so `/version` shows it.
- `make profile` runs the 50-user step against the same image and limits, with `--cpu-prof` into a mounted directory and the preload mounted under `/app/perf`; it reports CPU and database time per module per request, with `COMMIT` time on its own line.
- `perf:explain` captures the queries of the fixed visit through the preload, recreates the database and replays them as plans in one rolled-back transaction, without the visit's own transaction-control statements.
- `npm run perf:load -- --target=staging` is the read-only control run against `STAGING_URL`: 10 virtual users for 1 minute, the first (waking) request not counted.
- The pool size becomes configurable (`DB_POOL_MAX`, default 10 as now), so it can be recorded and, if it is the bottleneck, changed.

## Consequences

- Good: the baseline, the state after the move and the state after the fix are measured with one command on the same data model and limits.
- Good: k6 tags give percentiles per endpoint and per step, so a slow endpoint is not hidden by a fast one.
- Good: no measuring code in the production path; the profiler is part of Node and the preload is only used by `make profile` and `perf:explain`.
- Good: the threshold is checked on the median, so one noisy repeat doesn't fail `make load`.
- Bad: local numbers are lower than staging's; the staging run is a sanity check, not a baseline.
- Bad: k6 and the app share a machine, so very high load measures the machine as well; the report notes the host CPU load.
- Bad: three small scripts to maintain: the k6 report, the profile summary and the preload.
- Bad: attributing a query by its first table depends on the ownership rule; a query that joins another module's table would count for the module of its first table, which the rule forbids anyway.
- Bad: the plans come from single queries, not from the mix under load; if they disagree with the load results, D2 is the next step.
- Bad: a full `make load` takes about 30 minutes (three repeats of three steps, three premiere runs, app restarts between them).
