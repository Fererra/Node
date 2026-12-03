# ADR-0008: Measuring performance: k6 in Docker, a local baseline, Node's profiler

- Status: accepted
- Date: 2026-12-03

## Context

Lab 5 (spec `specs/05-performance.md`) asks for bottlenecks found from measurements of the running service: a load test with a baseline, p50/p95/p99, repeats and spread, CPU against waiting, memory, and query plans from the database. The numbers decide which module moves into a library, and the same measurement must run again after the move, so it has to be repeatable. The service is an HTTP API without a UI. Staging runs on a free Render instance (ADR-0006) that sleeps after 15 minutes and has a fraction of a CPU.

## Decision Drivers

- Repeatable: the same command, data and limits give comparable numbers before and after the refactoring.
- Percentiles per endpoint and per load step, and the spread between repeats.
- Shows where time goes: our code, the database driver, serialization, or waiting.
- Works with Node 26 and in CI-like environments; nothing to install on the developer's machine beyond Docker.
- Doesn't damage or overload staging.

## Considered Options

### Load generator

- **A1: k6 in Docker.** Scripted scenarios with a traffic mix, stages and thresholds; percentiles per tagged request; JSON summary. Runs from the `grafana/k6` image.
  - Pros: mixed scenarios and stages out of the box; tags per endpoint; nothing to install.
  - Cons: scenarios are JavaScript for k6's runtime, not Node; a second tool next to Vitest.
- **A2: autocannon.** A Node load generator.
  - Pros: npm dependency, same language.
  - Cons: one request pattern per run; a weighted mix, stages and repeats would be our own code.

### Where to measure

- **B1: Locally, the production image with CPU and memory limits, against a generated database, plus a small read-only run on staging.**
  - Pros: controlled and repeatable; can be profiled; staging still shows the real deployed system.
  - Cons: local numbers are not staging numbers; k6 and the app share one machine.
- **B2: Staging only.**
  - Pros: the real system.
  - Cons: a free instance with a fraction of a CPU that sleeps gives a large spread; no profiler; heavy load on a free service.

### Profiler

- **C1: Node's built-in `--cpu-prof`, plus `perf_hooks` (event loop delay) and process memory and CPU usage sampled during the run.**
  - Pros: part of Node 26, no dependency; the `.cpuprofile` opens in Chrome DevTools and speedscope.
  - Cons: the summary (top functions, CPU against wall time) is our own small script.
- **C2: clinic.js (doctor, flame).**
  - Pros: ready-made reports and advice.
  - Cons: support for current Node versions is uncertain; another dependency to keep working.

### Database analysis

- **D1: `EXPLAIN (ANALYZE, BUFFERS)` of the queries behind each endpoint, run by a script against the generated database.**
- **D2: `pg_stat_statements` during the load test.** Shows totals across real traffic, but needs the extension enabled in the Compose image.

## Decision

A1 + B1 + C1 + D1.

- `perf:data` generates a fixed data set (fixed seed) into its own database, `PERF_DATABASE_URL`.
- `make load` runs the production image with 1 CPU and 512 MB against it, k6 in Docker against the image, three repeats; the report records `/version`, the machine, the versions and the limits.
- `make profile` runs the same app under `--cpu-prof` with event-loop, CPU and memory sampling, and summarizes it.
- `perf:explain` writes the plans of the scenario's queries.
- `make load TARGET=staging` is the read-only control run: 10 virtual users for 1 minute.

## Consequences

- Good: before and after are measured with one command on the same data and limits.
- Good: k6 tags give percentiles per endpoint, so a slow endpoint is not hidden by a fast one.
- Good: no new runtime dependency in the app; the profiler is part of Node.
- Bad: local numbers are lower than staging's; the staging run is a sanity check, not a baseline.
- Bad: k6 and the app share a machine, so very high load measures the machine as well; the report notes it.
- Bad: the plans come from single queries, not from the mix under load; if they disagree with the load results, D2 is the next step.
