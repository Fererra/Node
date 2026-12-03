# 19 — Performance spec review (Lab 5)

## Prompt

> Review specs/05-performance.md and adr/0008-performance-measurement.md against the code and the assignment.
>
> The assignment: find bottlenecks from measurements of the running system (load scenarios in the spec; front end — Lighthouse/PageSpeed/web-vitals; a profiler and a load test with a baseline, p50/p95/p99, repeats and spread, CPU vs waiting, RAM; database analysis with EXPLAIN ANALYZE, indexes, row counts), then move the weakest module, chosen from the data, into a separate library with dependencies through DI, refactored, with a typed public contract; an audit of the conclusions against the numbers, the base module not knowing about implementations, top 3; DEFENSE and ADRs on the module boundary and the DI design; make load / make profile and /version.
>
> Check:
>
> - is anything in the assignment missing or contradicted;
> - is every requirement testable and covered by an acceptance criterion;
> - is anything impossible or unclear with this code base (endpoints, data model, the current module structure, Docker/Compose, CI, scripts/test-all.mjs);
> - is the load model realistic for this data model;
> - do the spec and ADR-0008 agree with each other.
>
> List findings with file:line where relevant, and questions for me. Do not change any files.

## Answer

I've reviewed both documents against the code and the assignment, and changed no files. Overall the spec covers most of the assignment and ADR-0008 mostly agrees with it. The real gaps are a load model whose data contradicts itself, three missing deliverables (no acceptance criteria for DEFENSE, ADR-0009 or the 3 targets), and several FRs that the current Dockerfile, dependency-cruiser setup and env scripts can't support yet.

### 1. Missing from the assignment or contradicting it

| #   | Finding                                                                                                                                                                                                                                                                                                                                                                               | Where                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| 1.1 | **Front end:** the assignment asks for Lighthouse, PageSpeed or web-vitals, and the spec declares them not applicable. The reasoning holds (there is no UI), but this is a deviation, and AC-10 only checks that the reason is written down. It needs confirming with the instructor (Q1).                                                                                            | `specs/05-performance.md:11-13`, `:76`, `:80` |
| 1.2 | **DEFENSE has no FR or AC.** AC-10 mentions "the defense" in passing, but nothing requires `docs/DEFENSE-LAB5.md` to exist or says what it must contain.                                                                                                                                                                                                                              | `:76`                                         |
| 1.3 | **ADR-0009 (module boundary and DI) has no AC.** It only appears in the Design section. The assignment explicitly requires ADRs on the boundary and on the DI design.                                                                                                                                                                                                                 | `:63`                                         |
| 1.4 | **"Audit of conclusions against the numbers"** is only partly covered. AC-6 checks that each bottleneck has a number. Nothing checks that the after numbers confirm or refute the conclusions, or that ADR-0009 cites the measurements.                                                                                                                                               | `:72`                                         |
| 1.5 | **"Refactored"** is not specified. FR-8 describes a move plus DI. It's unclear whether the top-3 bottlenecks get fixed, or whether the refactoring must improve anything. AC-9 ("no metric worse beyond the spread") suggests no fixes. Out of scope doesn't say either way (Q2).                                                                                                     | `:49`, `:75`, `:78-83`                        |
| 1.6 | **The base module not knowing implementations** is only half-covered. FR-8 and NFR-3 cover the library. The current pattern is that each module's `index.ts` picks Drizzle or in-memory itself (`src/modules/bookings/index.ts:30-33`, `src/modules/seats/index.ts:70-73`). The spec doesn't say whether only the extracted module changes or whether the pattern changes everywhere. | `:5`, `:49`                                   |
| 1.7 | **The Problem statement misdescribes the code.** It says modules construct infrastructure "inside the app". They actually do it in their own `index.ts`, and the app only passes `storage` (`src/app/app.ts:181-199`).                                                                                                                                                                | `:5`                                          |
| 1.8 | **`/version`:** the spec only records it. If the assignment means `/version` should also expose the library's version, that requirement is missing (Q6).                                                                                                                                                                                                                              | `:44`                                         |

### 2. Testability and AC coverage

| #   | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Where    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 2.1 | **The Targets have no AC.** p95 < 200/500 ms and "no 5xx" are not checked anywhere. It's also unclear whether they are k6 thresholds that fail `make load`, or just reference numbers (Q3).                                                                                                                                                                                                                                                                            | `:36-38` |
| 2.2 | **NFR-1 "same shape of results"** can't be checked as written. Either define it (for example, the same top-3 ranking and the same slowest endpoint) or move it to the rationale.                                                                                                                                                                                                                                                                                       | `:54`    |
| 2.3 | **NFR-2 "nothing else heavy running"** can't be verified. A checkable version: the report records host CPU idle or load average before each run.                                                                                                                                                                                                                                                                                                                       | `:55`    |
| 2.4 | **NFR-6 has no AC.**                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `:59`    |
| 2.5 | **FR-7's selection rule is undefined.** There are four criteria (p95/p99 share, CPU, DB time, premiere errors) with no rule for combining them or breaking ties. The endpoint → module mapping isn't defined either. `GET /showtimes/:id/seats` is a bookings route (`src/modules/bookings/http/bookings.routes.ts:115`) but also calls seats and showtimes. How DB time and CPU are attributed to a module is also unstated (by file path in the profile? by query?). | `:48`    |
| 2.6 | **The choice of weakest module is biased by the mix.** Bookings routes get 35 + 8 + 5 + 2 = **50 %** of all requests, so "share of slow requests" leans toward bookings regardless of how efficient it is. A per-request metric (p95 per endpoint, CPU or DB ms per request) is fairer.                                                                                                                                                                                | `:31`    |
| 2.7 | **AC-9 is strict to the point of being noisy.** "No metric worse beyond the min–max of 3 repeats", across every endpoint × step × percentile, will fail on noise (p99 and max especially, with k6 on the same machine). Limit it to p50/p95 and RPS, or allow a tolerance.                                                                                                                                                                                             | `:75`    |
| 2.8 | **AC-5 "staging row counts before and after"** has no stated method. CI deliberately has no staging DB URL (`.github/workflows/ci.yml:3-4`). Is the check psql with the Render URL from your machine, or proof from the k6 summary that only GETs were sent (Q5)?                                                                                                                                                                                                      | `:71`    |
| 2.9 | **AC-1's checksum conflicts with time-relative data** (see 4.2).                                                                                                                                                                                                                                                                                                                                                                                                       | `:67`    |

### 3. Impossible or unclear with this code base

| #    | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Where            |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| 3.1  | **`deps:check` only scans `src`** (`package.json:18`: `depcruise src`). Every rule is anchored at `^src/` (`.dependency-cruiser.mjs`). A package in `packages/` would not be checked at all, so NFR-3 and AC-7 would pass silently. The spec should require extending both the command and the rules.                                                                                                                                                                                               | `:57`, `:73`     |
| 3.2  | **The Dockerfile won't build with workspaces.** It copies only `package.json`, `package-lock.json` and `src` before `npm ci` and the build (`Dockerfile:8-13`, `:17-18`). Workspaces need `packages/*/package.json` before `npm ci`, plus the package build. The CI `image` job is a required check (`ci.yml:52-54`). Nothing in the spec says "the image still builds and `/ready` passes in CI".                                                                                                  | FR-8, AC-8       |
| 3.3  | **tsconfig, Vitest, coverage and Stryker cover `src` and `test` only** (`tsconfig.json` `include`, `tsconfig.build.json` `rootDir: src`). The package's "own build and tests" also need wiring into `npm run check` / `make test`. Otherwise AC-8 passes while the package tests never run.                                                                                                                                                                                                         | FR-8, AC-7       |
| 3.4  | **`PERF_DATABASE_URL` isn't wired anywhere.** It's missing from `.env.example`, from `DATABASE_URL_NAMES` (`scripts/test-env.mjs:5-9`) and from `docker/postgres/init.sql`. FR-1's "refuses if same as DATABASE_URL/…" can reuse `sameDatabasePairs`, but who creates `cinema_perf`, and who migrates it before filling?                                                                                                                                                                            | `:42`            |
| 3.5  | **Container networking on Windows.** CI uses `--network host` (`ci.yml:88`), which doesn't behave the same on Docker Desktop for Windows. The app container (FR-3), k6 and Postgres need a shared network, for example a Compose `perf` profile. That belongs in the ADR.                                                                                                                                                                                                                           | FR-3, ADR `:57`  |
| 3.6  | **`--cpu-prof` in the image fails to write.** The container runs as `USER node` in `/app`, which root created (`Dockerfile:26`, `:35`), so the profile can't be written to the cwd. It needs `--cpu-prof-dir` on a mounted volume. Graceful exit is fine: SIGTERM → `process.exit(0)` (`src/app/main.ts:40-45`). FR-4 also doesn't say whether the profile run uses the image with 1 CPU / 512 MB or Node on the host. Without the same limits, its CPU numbers can't be compared with `make load`. | `:45`, ADR `:58` |
| 3.7  | **Connection wait time isn't available.** `pg.Pool` doesn't expose it. It needs instrumentation (wrapping `pool.connect`, or sampling `waitingCount`). The spec doesn't say whether that goes in the app code, behind an env flag, or in a `--import` preload. A preload keeps the production code unchanged and fits ADR C1.                                                                                                                                                                       | `:45`            |
| 3.8  | **The pool size is hard-coded to `max = 10`** (`src/shared/db/database.ts:36`) and not configurable. With 100 VUs on one showtime, this will likely be the premiere bottleneck. The report should record it as a measured setting.                                                                                                                                                                                                                                                                  | NFR-1            |
| 3.9  | **FR-5 doesn't say where the queries come from.** They are generated by Drizzle. Hand-copied SQL drifts from what actually runs. The queries could be captured from the existing `logQuery` debug hook (`database.ts:52-55`). `EXPLAIN ANALYZE` on `INSERT`/`UPDATE`/`DELETE` executes them, so it must run inside `BEGIN … ROLLBACK`.                                                                                                                                                              | `:46`            |
| 3.10 | **`make load TARGET=staging` has no npm equivalent.** The Makefile must only call npm scripts (`Makefile:1`, spec 03 NFR-5), but FR-6 gives no `npm run perf:load -- …` form.                                                                                                                                                                                                                                                                                                                       | `:47`            |
| 3.11 | **The k6 report needs settings the spec doesn't name.** Per-step percentiles need a separate k6 run per step or a stage tag (k6 doesn't tag stages). p99 needs `summaryTrendStats`. The `grafana/k6` image tag must be pinned for NFR-1. It's also unclear whether the 30 s warm-up happens once or before every step.                                                                                                                                                                              | `:32`, `:44`     |
| 3.12 | **The local `/version` is unspecified.** The SHA comes from the build-arg. What happens on a dirty tree? Should `make load` refuse, or mark it `-dirty`?                                                                                                                                                                                                                                                                                                                                            | `:44`            |

### 4. Load model vs the data model

| #    | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4.1  | **The data contradicts itself.** Showtimes are generated only "30 days ahead" (`:24`), but bookings are "spread over past and future showtimes" (`:27`). As written, there are no past showtimes.                                                                                                                                                                                                                                                                                                                           |
| 4.2  | **Fixed seed vs "now".** Future-only listing (`drizzle-showtimes.repository.ts:29`, `starts_at > now`) and `SHOWTIME_STARTED` depend on the clock. Data generated on Monday and measured on Thursday gives fewer showtimes and more 422s. The after run (days later) would see different data. Either generate dates relative to run time (then define the checksum without dates) or regenerate before every run.                                                                                                          |
| 4.3  | **Seat capacity isn't checked.** Capacity is 1 500 showtimes × 150 seats = 225 000 seat-slots. 85 000 reserved bookings at the API's 1–10 seats each average ≥ 2.65 seats if uniform, which needs more than 225 000 slots. That's impossible, and cancelled bookings hold no seats (`drizzle-bookings.repository.ts:143`). The spec needs a seats-per-booking distribution and a target occupancy (for example, 1–4 seats, ~2 on average, ~75 % full). High occupancy also turns typical `POST /bookings` into mostly 409s. |
| 4.4  | **Writes change the data between repeats.** With 8 % bookings and 2 % cancellations, repeat 2 doesn't start "from the same data" (`:19`). Each repeat (and the premiere run) needs a reset, for example `CREATE DATABASE … TEMPLATE cinema_perf_template`. The premiere run also needs an empty target showtime.                                                                                                                                                                                                            |
| 4.5  | **Weighted mix or visit flow?** The spec says both "repeats a visit" and "per 100 requests". A realistic flow is movies → showtimes → seats → book with seat ids from that hall (otherwise 422 `SEAT_NOT_IN_HALL`). Cancelling a random booking id gives 404 unless the booking belongs to the user, so cancel needs `/me/bookings` → a RESERVED future booking. Each POST needs a unique `Idempotency-Key`. None of this is in the spec.                                                                                   |
| 4.6  | **Think time isn't given,** so RPS per step is unknown and the targets "at 50 VUs" mean nothing on their own. Give the think time and record RPS (already in FR-3).                                                                                                                                                                                                                                                                                                                                                         |
| 4.7  | **Premiere is underspecified.** Duration or iteration count, seats per request, and whether VUs pick random seats or the same "best" seats (that choice decides how much lock contention on the `booking_seat` PK you measure) are all open. After about 150 seats every answer is 409, so most of the run measures the 409 path.                                                                                                                                                                                           |
| 4.8  | **Users are uniform.** 100 000 bookings over 20 000 users is about 5 each, so `/me/bookings` is always tiny. A skewed distribution (a few heavy users) would exercise the correlated `array_agg` subquery (`drizzle-bookings.repository.ts:20-25`) more realistically. This one is optional.                                                                                                                                                                                                                                |
| 4.9  | **The staging run can't use perf data ids.** Staging has the small seed. The script has to discover movies and showtimes through the API, and needs known seed user ids for `/me/bookings` (there is no endpoint that lists users; see `test/e2e/seed-ids.ts`). The first request after sleep is a cold start, and the spec doesn't say whether to warm up and drop it (ADR `:8` notes the 15-min sleep).                                                                                                                   |
| 4.10 | **Postgres has no limits.** Only the app gets 1 CPU / 512 MB, and Postgres in Compose has none. NFR-1 says "the same limits", so record the Postgres limits and config (or the absence of limits) in the report.                                                                                                                                                                                                                                                                                                            |

### 5. Spec vs ADR-0008

- **Mostly consistent:** k6 in Docker, local plus a read-only staging run, `--cpu-prof` + `perf_hooks`, EXPLAIN, three repeats, 1 CPU / 512 MB, staging at 10 VUs for 1 min.
- **Premiere and steps:** the ADR Decision (`adr/0008-performance-measurement.md:57`) mentions neither the premiere run nor the 10/50/100 steps.
- **"Works in CI-like environments"** (ADR `:15`): the spec never runs perf in CI. Either drop that driver or say why it matters.
- **Profile limits:** ADR `:58` says "the same app". The spec doesn't say whether that means the same image and limits (see 3.6).
- **Report generator:** the ADR mentions an own summary script only for the profile, but `make load` also needs k6 JSON → markdown with median and spread. That's a second script, which should be listed as a consequence.
- **Pinned versions:** neither document pins the k6 image version or says how Postgres is configured. Both affect reproducibility.
- **Status:** the ADR is "accepted" while the spec is a draft (commit `d7f89fc`). That's fine if intended, but the ADR will need updating with the answers below.

### Questions

1. **Lighthouse:** has the instructor accepted "not applicable" for an API-only service? If not, the fallback could be Lighthouse on a minimal page (`/docs` or a static page), but that measures nothing meaningful.
2. **Fixes:** are you expected to fix any of the top-3 bottlenecks (indexes, pool size), or only to extract the module? AC-9's wording depends on this.
3. **Targets:** should the p95 targets fail `make load` (k6 thresholds), or are they reference numbers for the analysis?
4. **Which modules change:** does the DI change ("implementations provided by the app") apply only to the extracted module, or to all modules?
5. **Staging row counts:** how will you check them (psql with the staging URL from your machine, the Render dashboard, or an API-only proof)?
6. **`/version`:** should it expose anything new (for example the library's version), or just stay as the SHA of the measured instance?
7. **Data dates:** do you prefer data generated relative to "now" and regenerated or reset before every run, or absolute dates with the app clock pinned? The second makes it unlike production.
8. **Profile run:** inside the limited container or on host Node? I recommend the container with a mounted `--cpu-prof-dir`, for comparability.

## Prompt 2

> My answers:
>
> Q1 (1.1): Lighthouse stays "not applicable": there is no UI, and Lighthouse on an empty page would measure nothing. The spec says so openly; I'll confirm with the instructor and add a minimal page only if required.
> Q2 (1.5): The top bottleneck is fixed if it lies in the moved module or its queries, and protected: a k6 threshold on its endpoint in make load and a test that fails if the cause returns. The second and third are fixed if cheap, otherwise future work. New FR-10.
> Q3 (2.1): Targets are reference values with a met / not met column; the baseline may miss them. make load fails only if a run breaks (k6 error, > 1 % unexpected statuses) or, after the fix, if the protecting threshold is not met.
> Q4 (1.6): Only the extracted module gets its implementations from the app; the others keep their index.ts choice (out of scope).
> 1.7: Problem fixed.
> Q5 (2.8): psql from my machine before and after (read-only), plus the k6 summary showing only GETs.
> Q6 (1.8, 3.12): /version stays the SHA; a dirty tree gives <sha>-dirty, marked in the report; baseline and after must be from a clean tree.
> Q7 (4.1, 4.2, 4.4): Dates relative to the run: 30 days back and 30 ahead (3 000 showtimes). perf:data builds cinema_perf_template; the perf database is recreated from it before every repeat and before the premiere run. Checksum without dates.
> 4.3: 1–4 seats per booking (30/45/15/10 %), at most 90 % of a showtime taken, about 39 % overall; one empty future showtime for the premiere.
> 4.5, 4.6: A visit flow with probabilities instead of a weighted mix, seats from the last seat map, cancel only own RESERVED future bookings from /me/bookings, a unique Idempotency-Key per POST, 1 ± 0.5 s pauses; the report records the actual mix.
> 4.7: Premiere: 100 VUs, 60 s, 2 random free seats from the map; 201/409 counts, both latencies and the sell-out time.
> 4.8: 10 % of users make half of the bookings.
> 4.9: The staging run discovers movies and showtimes through the API and uses the seed users; the first request is not counted.
> 4.10, 3.5: A Compose profile perf: app 1 CPU / 512 MB, its own PostgreSQL 2 CPU / 1 GB, k6 (pinned), one network; no --network host. PostgreSQL settings recorded.
> Q8 (3.6): The profile runs in the same image and limits, --cpu-prof into a mounted directory.
> 3.7: A preload (--import), only for make profile, times pool.connect, samples waitingCount, event loop delay, CPU and memory; no production code change.
> 3.8: DB_POOL_MAX from env, default 10, recorded.
> 3.9: Queries captured from the logQuery hook during one visit; writes inside BEGIN … ROLLBACK.
> 3.10: npm run perf:load -- --target=staging.
> 3.11: One k6 run per step (30 s warm-up + 2 min), summaryTrendStats with p(50), p(95), p(99), max; pinned image tag in the report.
> 3.1–3.3: New FR-9: deps:check scans src and packages with rules for the package; the Dockerfile builds the workspace; tsconfig, Vitest, coverage thresholds and Stryker cover the package; AC-8 checks the image job.
> 2.5, 2.6: FR-7 now has per-request metrics, attribution rules (route owner, file path, repository) and a selection rule with a tie-break.
> 2.2, 2.3: NFR-1 "same shape" = the same top 3 and slowest endpoint in every repeat; NFR-2 records host CPU load.
> 2.7: AC-9 compares p50, p95 and RPS per endpoint at 50 VUs with a tolerance of max(spread, 10 %).
> 1.2–1.4, 2.4: New AC-10 (audit against after numbers), AC-11 (ADR-0009 cites the numbers), AC-12 (DEFENSE), AC-13 (NFR-6).
> ADR-0008: Decision updated (Compose profile, template reset, steps and premiere, preload, query capture, DB_POOL_MAX, staging); the "CI-like" driver replaced with "Windows and Linux with only Docker and Node"; the report script and the run time added to Consequences.
>
> Files updated locally, not committed: specs/05-performance.md, adr/0008-performance-measurement.md. Re-read them against my answers, the code and the assignment. Anything unresolved or contradictory? Do not change any files.

## Answer 2

Most of your answers are in the spec and ADR-0008 correctly. I found 5 problems that would break or distort the plan, and some smaller wording gaps. I didn't change any files.

### Matches your answers

Q1–Q8 and points 1.7, 2.2–2.7, 3.1–3.11 and 4.1–4.10 are all reflected in the text. I recomputed two of the numbers:

- **Visit mix:** 1 + 1 + 1.5 + 0.32 + 0.2 + 0.08 = 4.1 requests per visit, which gives 24 / 24 / 37 / 8 / 5 / 2 %. That matches the stated mix.
- **Occupancy:** 85 000 reserved bookings × 2.05 seats on average = 174 250 seats out of 450 000 slots, or 38.7 %. That matches "about 39 %".

### Real problems

1. **The library can't import `src/shared`, but every module uses it.** The bookings application imports `shared/errors` (`AppError`, `NotFoundError`, `UnauthorizedError`), `shared/context` (the current user, read implicitly from the request context), `shared/kernel/*`, `clock`, `logger` and `unit-of-work` (`src/modules/bookings/application/bookings.service.ts:2-12`, `errors.ts:1`).
   - FR-8 (`specs/05-performance.md:55`) lists only storage, transactions, clock, logger and other modules.
   - NFR-3 (`:65`) doesn't say whether `src/shared` counts as "the app".
   - **Errors:** `src/app/error-handler.ts:3` maps errors by `AppError`. If the package declares its own errors, the handler needs a typed way to recognise them, such as an exported error base class or a `code` field in the contract.
   - **Request context:** the current user comes from the request context, not a parameter. It has to become an explicit port or an argument, or the "dependencies through DI" claim isn't true.
   - **Kernel helpers:** they need either copying into the package or a small shared package of their own.

   The spec should decide all three.

2. **NFR-4 "exported interfaces and types only" contradicts FR-8.** FR-8 needs an exported factory function. The module today also exports error classes, which are runtime values (`src/modules/bookings/index.ts:16-21`). Suggested wording: "the public API is typed (factory, error classes, interfaces, types); no `any` in it".

3. **FR-5's query capture doesn't work as written.**
   - `logQuery(query)` drops the parameters (`src/shared/db/database.ts:53-54`), so there's nothing to `EXPLAIN` with real values.
   - The image logs at a fixed `info` level (`src/app/main.ts:11`, `src/app/logger.ts:28`), and there is no `LOG_LEVEL` env, so debug query logs never appear in the measured image.

   Either way, that means changing the production code. The clean fix fits your preload approach: have the profile preload also wrap `pg.Client.prototype.query`, which sees the SQL text and its values, and record the queries during one visit.

4. **The premiere run sells out in the first seconds, then has nothing to do.** 150 seats at 2 per booking is 75 bookings. 100 VUs get through that in about a second, and for the remaining ~59 s "2 random free seats from the map" has no free seats to pick (`:36`). The spec has to say what a VU does then. Options:
   - stop at sell-out;
   - keep booking random seats and get 409s;
   - move to the next of several empty premiere showtimes.

   The third gives more than one sample. It's also a single run with no spread, yet FR-7 uses its errors as one of the four criteria (`:53`). Since the reset is cheap, three premiere repeats would give it a spread like everything else.

5. **Background index builds can hit the measurement.** The image runs data and index migrations in the background after it starts listening (`src/app/main.ts:1-4`). `booking_showtime_id_idx` is an index migration (`migrations/indexes/0000_booking_showtime_id_idx.sql`). FR-1 says only "migrates" (`:45`). If the template doesn't have all three kinds applied (schema, data, indexes), the app builds the index `CONCURRENTLY` during the warm-up or the measured minutes. FR-1 should say "all three kinds".

### Contradictions and gaps

6. **FR-10 vs AC-9.** FR-10 fixes the top bottleneck only "if it lies in the moved module or in its queries" (`:57`). AC-9 always requires "the fixed bottleneck is better" (`:84`). The plausible top bottleneck is the pool (`DB_POOL_MAX`, shared code), which is not in the module. The spec doesn't say what happens to FR-10 and AC-9 in that case.

7. **`DB_POOL_MAX` is only in the ADR.** It appears in the Decision (`adr/0008-performance-measurement.md:62`) but in no FR. That production config change also sits awkwardly with the ADR's driver "doesn't change the production code for measuring" (`:16`). Add it to the spec, for example as part of FR-3 or FR-10, with a test in `config.test.ts`. Also make the driver say "no measuring code" rather than "no change".

8. **"Unexpected statuses" isn't defined for the typical scenario.** `make load` fails on more than 1 % of them (`:47`). The typical scenario can legitimately get:
   - `409` when two VUs pick the same seat from stale maps;
   - `422 SHOWTIME_STARTED` when a showtime starts during the 30-minute run (about 2 per hour start, with 10 halls × 5 per day);
   - `404` on cancel, if a booking was already cancelled.

   List the expected statuses per endpoint per scenario.

9. **The k6 threshold from FR-10 has no value.** Is it the target, or the baseline minus the improvement? Also, once the threshold is in the scripts, re-running the baseline commit's measurement with the new scripts would fail. That's fine, but say that the baseline is measured before the threshold exists.

10. **AC-2's "top 3 the same in every repeat" can't be computed from one repeat.** The top 3 bottlenecks combine load, profile and EXPLAIN, and only the load test repeats. Define it as "the top 3 endpoints by p95 at 50 VUs". Also say what happens when two endpoints are within the spread of each other; as written, noise would fail the AC.

11. **Two URLs for the perf database.** `perf:data` runs on the host, and the app runs in the Compose network, so the perf PostgreSQL needs a published host port (not 55432, which the dev database uses) for `PERF_DATABASE_URL`, plus a service-name URL for the app. The spec names neither.
    - Recreating the database while the app holds pool connections needs `DROP DATABASE … WITH (FORCE)` or an app restart before each repeat.
    - A restart resets JIT warmth, which the 30 s warm-up then covers.

    Say which.

12. **Workspaces in the Docker runtime stage.** With workspaces, `node_modules/<package>` is a symlink to `packages/<name>`. The runtime stage copies only `node_modules` and `dist` (`Dockerfile:27-30`), so the app would crash at the first import. FR-9's "the Dockerfile builds the workspace" (`:56`) should also say the runtime stage contains the package's `dist` and `package.json`.

13. **The preload in the image.**
    - A preload mounted outside `/app` can't resolve the bare `import 'pg'`. Mount it under `/app`, or use `createRequire('/app/')`.
    - The mounted profile directory must be writable by the `node` user (uid 1000) on Linux.
    - The profiler and the preload add overhead, so the profile run's latencies shouldn't be compared with `make load`. The spec should say so.

14. **The generated data has no idempotency keys.** Real data would have about 100 000 `idempotency_key` rows, one per booking. Without them the `claimKey` insert and its PK index are cheaper than in reality (`src/modules/bookings/infrastructure/drizzle-bookings.repository.ts:49-61`). Two generator constraints are also missing: cancelled bookings need `cancelled_at` between `created_at` and `starts_at`, and the split of bookings between past and future showtimes isn't stated.

15. **FR-7's criteria favour bookings.**
    - Only bookings routes are hit in the premiere run (seat map and `POST /bookings`), so "errors under premiere" can only ever point at bookings.
    - "p95 against the target" is undefined for modules without routes (`seats`, `users`).

    Say how the rule treats a criterion a module can't have.

16. **One after run mixes the move and the fix** (FR-11, `:58`). You can't show the move alone didn't regress anything. Measuring once after the move and before the fix would make the AC-10 audit cleaner. This is optional.

### Smaller points

- AC-9 should also require a clean tree. Only AC-2 says it (`:77`).
- `-dirty` needs new code: `scripts/git-sha.mjs` and the CI build pass only the bare SHA. Specify where it's computed (the `perf:load` script passing `GIT_SHA` to the build).
- The ADR is still "accepted" after these changes. Its Decision doesn't mention the failure rule or the FR-10 threshold; that's fine at ADR level.

### Questions

1. Should `src/shared` (errors, context, kernel) move into a small shared package, be copied into the library, or be replaced by ports? This decides most of ADR-0009.
2. If the top bottleneck is the pool size or something else outside the module, does FR-10 fix it anyway, or do AC-9 and the threshold apply to the top bottleneck inside the module?
3. Premiere after sell-out: stop, keep getting 409s, or several premiere showtimes? And should the premiere run have three repeats?
4. Query capture: is the preload wrapping `pg.Client.prototype.query` acceptable, or do you prefer a `LOG_LEVEL` env plus logging the parameters (a production change)?
5. Before each repeat: restart the app, or `DROP DATABASE … WITH (FORCE)` under a running app?

## Prompt 3

> My answers:
>
> Q1 (1): The spec now sets the constraints; ADR-0009 will give the details from the data. The packages import nothing from src/ (including src/shared). Clock, logger, unit of work and other modules are the module package's own ports, satisfied structurally by the app's existing implementations. The current user is an explicit argument of the service's methods; the request context stays in the app. The package's errors are its own classes with a code from docs/api.md, and the app's error handler maps them by code. Pure helpers that both need move into packages/kernel, with no dependencies and no state. In FR-8 and NFR-3.
> 2: NFR-4 now says the public API is typed (factory, error classes, interfaces, types) with no any.
> Q4 (3): The preload wraps pg.Client.prototype.query and records queries with their values; perf:explain uses it. No LOG_LEVEL change.
> Q3 (4): 5 empty premiere showtimes; when one is sold out the VUs move to the next; the run ends when all 5 are sold out or after 60 s; three repeats.
> 5: The template has all three kinds of migrations applied before it is filled.
> Q2 (6): The top bottleneck is fixed wherever it lies, including shared configuration such as the pool size; AC-9 applies to it. If it is outside the module, the module's own worst point is fixed too when cheap.
> 7: DB_POOL_MAX is in FR-3 with a test in config.test.ts; the ADR driver now says "no measuring code in the production path".
> 8: A table of expected statuses per endpoint and scenario; anything else and every 5xx is unexpected.
> 9: The threshold is the endpoint's target if the baseline missed it, otherwise the baseline median p95 minus its spread; it is added after the baseline.
> 10: AC-2 and NFR-1 use the top 3 endpoints by p95 at 50 VUs; values within each other's spread count as tied.
> Q5 (11): PERF_DATABASE_URL on host port 55433 for the host scripts; the app uses postgres-perf:5432 inside Compose. Before each repeat and premiere run the app is stopped, the database recreated from the template with DROP DATABASE ... WITH (FORCE), the app started and /ready awaited.
> 12: FR-9: the runtime stage contains each package's dist and package.json.
> 13: The preload is mounted under /app/perf, the profile directory is writable by node (uid 1000), and profile latencies are not compared with make load.
> 14: One idempotency key per booking; cancelled_at between created_at and the start; half of the bookings on past and half on future showtimes.
> 15: FR-7: criteria are p95 against the target (only for modules with routes), DB time per request and CPU time per request; a criterion a module can't have is skipped; the premiere runs are evidence, not a criterion.
> 16: Two after runs: docs/perf/after-move/ and docs/perf/after-fix/.
> Smaller: AC-9 requires a clean tree; -dirty is computed by the perf:load script and passed as GIT_SHA to the build.
>
> Files updated locally, not committed: specs/05-performance.md, adr/0008-performance-measurement.md. Re-read them against my answers, the code and the assignment. Anything unresolved or contradictory? If not, say the spec is ready for implementation. Do not change any files.

## Answer 3

Not ready yet. Your answers are in both files and the spec now covers the whole assignment, but four places contradict each other or can't work as written. Each is a one- or two-sentence fix, and only #4 needs a decision from you. Once they're in, the spec is ready for implementation. I didn't change any files.

### Must fix before implementation

1. **The threshold would make the after-move run fail.** FR-10 adds the threshold "after the baseline" (`specs/05-performance.md:74`). FR-11 runs after the move and before the fix (`:75`). FR-3 fails `make load` if the threshold isn't met (`:58`). So if the threshold is added before the after-move run, that run fails, because nothing has been fixed yet. Say "added together with the fix, after the after-move run".

2. **The threshold's step and size aren't pinned down.**
   - **Step:** each step is its own k6 run with the same scripts (`:36`). A threshold based on the 50-VU p95 would also apply to the 10- and 100-VU runs, and would likely fail at 100 VUs. Say it applies only to the 50-VU step.
   - **Size:** the threshold is "baseline median p95 minus the spread" (`:74`), but AC-9 requires an improvement of more than `max(spread, 10 %)` (`:101`). If the spread is under 10 %, the threshold passes while the AC fails. Use the same formula in both.

3. **`perf:explain` can't replay the writes as written** (`:60`).
   - The writes in the visit have already run when they are captured. Re-running `EXPLAIN ANALYZE` on the same `INSERT INTO booking (id …)` hits a unique violation. The `booking_seat` and `idempotency_key` inserts take the `ON CONFLICT` path and show 0 rows, so you'd get a different plan from the real one.
   - Say that the perf database is recreated from the template after the capture and before the `EXPLAIN`.
   - "One pass of the typical visit" is random, so it may skip `POST /bookings`, `/me/bookings` or the cancel. AC-4 needs every query, so the capture pass should be a fixed visit that hits all six endpoints.

4. **"Database time per request per module" doesn't say where it's measured.** FR-7 (`:63-64`) uses it as a criterion, but nothing produces it.
   - The profile gives CPU by file. The preload times `pool.connect`, but not the queries.
   - The query capture is only used by `perf:explain`, which is one pass, not a load run.
   - Telling which repository sent a query needs either a stack trace per query or a tag from the request context.

   Decide, for example: the preload also times each query during `make profile` and attributes it by the first `src/modules/<m>/` or `packages/<m>/` frame of a stack trace taken at the query. That's acceptable there, because profile latencies are already not compared. In FR-4 or FR-7.

### Worth a line, not blocking

5. **Mapping errors "by code"** (`:70`). Today the handler checks `instanceof AppError` (`src/app/error-handler.ts:51`). Errors from `pg` and Node also carry a `code` (`23505`, `ECONNREFUSED`), so mapping by code must accept only codes from the `docs/api.md` list. That list (`ErrorCode`, `src/shared/errors.ts:1`) lives in `src/shared`, which the package can't import. Put the code union in `packages/kernel`, or let the app type-check the package's codes against `ErrorCode`.

6. **`packages/kernel` vs `src/shared/kernel`.** Eight files in `src/` import `src/shared/kernel` today, including movies and showtimes. Say whether it moves entirely, so those modules import the package and the `shared-kernel-*` rules are rewritten, or whether it's copied. NFR-3's "may import only `packages/kernel`" should also allow `node:` built-ins: the module uses `node:crypto` (`bookings.service.ts:1`, `domain/booking.ts:1`).

7. **ADR vs spec on `-dirty`.** The ADR says "the image tag carries `-dirty`" (`adr/0008-performance-measurement.md:58`). The spec puts it in `GIT_SHA`, which is what `/version` reports (`:58`). Use the same wording in both; probably both.

8. **The premiere run reads well now.** Five showtimes × 75 bookings = 375 bookings, and the run ends at sell-out or after 60 s. Recreating the database from the template before each premiere run also undoes any typical-run bookings on those showtimes. Nothing to change.

### Checked and consistent

- **Shared code:** no imports from `src/shared`, an explicit current user, and the unit of work as a port. The transactions stay correct because the Drizzle repositories and the context stay in the app.
- **Expected statuses:** the table matches `docs/api.md`. A repeated cancel returns `200`, so it isn't missing.
- **Perf database:** host port 55433 plus `postgres-perf:5432`, and stop / `DROP … WITH (FORCE)` / start / `/ready` before each run.
- **Migrations:** all three kinds are in the template, which removes the background index build.
- **Generated data:** idempotency keys, `cancelled_at` and the past/future split.
- **FR-7:** skipped criteria, with premiere runs as evidence rather than a criterion.
- **Two after runs:** after the move and after the fix.
- **NFR-4:** the wording now allows the factory and the error classes.
- **ADR-0008:** the Decision and Consequences match the spec, apart from #7. 40 minutes is a plausible run time.
- **Assignment:** every item maps to an FR or AC, with Lighthouse declared not applicable and to be confirmed with your instructor.

### Question

For #4: are stack-trace attribution in the profile run and a fixed capture visit for `perf:explain` acceptable? If yes, those are the last two sentences the spec needs.

## Prompt 4

> My answers:
>
> 1: The threshold is added together with the fix, after the after-move run (FR-10).
> 2: It applies to the 50-user step only, and its value is the baseline median p95 minus max(baseline spread, 10 %), the same formula as AC-9 (FR-10, AC-9).
> 3: perf:explain uses a fixed capture visit through all six endpoints (new scenario "Capture visit"), and recreates the perf database from the template after the capture and before EXPLAIN (FR-5, ADR D1).
> 4 (your question): Yes. During make profile the preload times every query and attributes it by the first src/modules/<m>/ or packages/<m>/ frame of a stack trace; the profile summary reports CPU and database time per module per request, and FR-7 takes both from there (FR-4, FR-7, AC-3, ADR C1).
> 5: ErrorCode moves into packages/kernel; the error handler maps only codes in ErrorCode (FR-8).
> 6: src/shared/kernel moves entirely into packages/kernel; every module imports it from there and the shared-kernel-\* rules are rewritten. NFR-3 allows node:\* built-ins (FR-8, NFR-3, AC-7).
> 7: -dirty is in both the image tag and GIT_SHA, in the spec (FR-3) and the ADR.
>
> Files updated locally, not committed: specs/05-performance.md, adr/0008-performance-measurement.md. Re-read them against my answers, the code and the assignment. Anything unresolved or contradictory? If not, say the spec is ready for implementation. Do not change any files.

## Answer 4

Almost ready. Your seven answers are all in the spec and ADR-0008, and I found no contradictions between them. Two of the new mechanisms won't work as written, though, and one tooling detail would break `npm run check` in CI. Each is a sentence or two to fix. I didn't change any files.

### Must fix

1. **Attributing queries by stack trace will often give no module or the wrong one** (FR-4, `specs/05-performance.md:60`; ADR C1, `adr/0008-performance-measurement.md:40`). Here is what happens between the repository and `pg.Client.prototype.query`:
   - **Pool waits:** outside a transaction, Drizzle calls `pool.query`, and `pg-pool` calls `client.query` from its `connect` callback. If the pool is busy, which is exactly the case under load, that callback runs when another request releases its client. The stack then belongs to the other request, so the time goes to the wrong module.
   - **Thenables:** repositories return Drizzle query builders, which `await` treats as thenables (`listByUser`, `getByHall`, …). I'd expect V8's async stack traces to drop the repository frame there. I haven't verified this, but I wouldn't build FR-7 on it.

   **The fix: attribute by table instead.** Each table has an owning module (`src/shared/db/schema/<module>.ts`), and dependency-cruiser already enforces that a module's infrastructure uses only its own schema (`infrastructure-only-own-schema`, `.dependency-cruiser.mjs:192-201`). So "the first table after `FROM`/`INTO`/`UPDATE` → its owning module" is the same thing as "the module whose repository sent it", and it's guaranteed by an existing rule. It also costs nothing and needs no stack trace. Time the query at `Client.query`, so the connection wait stays a separate number.

2. **Replaying the capture visit's writes one by one doesn't reproduce them** (FR-5, `:61`; ADR D1, `:49`). After the database is recreated from the template, the cancellation's `UPDATE booking … WHERE id = <new id>` and `DELETE FROM booking_seat …` refer to the booking the visit created, which no longer exists. If each write runs in its own `BEGIN … ROLLBACK`, they hit 0 rows, which isn't the real plan. Say "the captured queries are replayed in their original order inside one transaction, rolled back at the end".

3. **Packages must resolve before they're built.** `npm run check` runs `typecheck` and `deps:check` before `build` (`package.json:12`). If a package's `exports` point to `dist/`, then `tsc --noEmit`, dependency-cruiser (`not-to-unresolvable`) and Vitest all fail on a clean checkout, which is every CI run. FR-9 (`:74`) should pick one of:
   - building the packages first in `check` and `test-all`;
   - an `exports` condition pointing to the TypeScript sources (for example `"source"`), used through `customConditions` in tsconfig, Vitest and dependency-cruiser's `conditionNames`;
   - TypeScript project references.

### Wording

4. **`max(baseline spread, 10 %)` mixes milliseconds and a percentage** (FR-10 `:76`, AC-9 `:106`). Write `max(spread in ms, 10 % of the baseline median)`.

5. **The k6 threshold is checked per run, but AC-9 compares medians.** k6 evaluates the threshold in each of the three repeats, so one noisy repeat fails `make load` even when the median is fine. That's acceptable, but state it, or have the report script check the threshold on the median instead.

### Checked and consistent

- **Threshold:** added with the fix, after the after-move run, and applied only to the 50-user step.
- **Capture visit:** a fixed visit through all six endpoints, with the database recreated before the `EXPLAIN`.
- **Profile outputs:** CPU and database time per module per request in the profile summary, with FR-7 and AC-3 reading them from there.
- **Error codes:** `ErrorCode` is in `packages/kernel`, and the error handler maps only codes in that list.
- **Kernel move:** `src/shared/kernel` moves entirely, the rules are rewritten, and `node:*` built-ins are allowed.
- **`-dirty`:** it goes into both the image tag and `GIT_SHA`, in the spec and the ADR.
- **The rest:** the earlier rounds still hold, and every assignment item still maps to an FR or AC.

Once 1–3 are in the spec (and 4–5 if you want them), the spec is ready for implementation. For 1, the table-ownership rule should replace the stack-trace wording in FR-4, FR-7, AC-3 and ADR C1.

## Prompt 5

> My answers:
>
> 1: Attribution by table instead of stack trace: the first table after FROM / INTO / UPDATE / DELETE FROM -> the module that owns it (src/shared/db/schema/<module>.ts); the infrastructure-only-own-schema rule makes that the module whose repository sent it. Queries are timed at Client.query, so connection wait stays separate. In FR-4, FR-7, AC-3 and ADR C1 (with why a stack trace wouldn't work).
> 2: The captured queries are replayed in their original order inside one transaction, rolled back at the end (FR-5, AC-4, ADR D1).
> 3: An exports "source" condition pointing to the TypeScript sources, used by tsconfig (customConditions), Vitest, dependency-cruiser (conditionNames) and Stryker; Node at runtime uses "default" (dist). So typecheck, deps:check and the tests work on a clean checkout before anything is built (FR-9, AC-8).
> 4: New "Tolerance" section: max(the baseline spread in ms, 10 % of the baseline median); FR-10 and AC-9 refer to it.
> 5: The threshold is checked by the report script on the median p95 of the three repeats, not by k6 per repeat (FR-3, FR-10, ADR Decision and Consequences).
>
> Files updated locally, not committed: specs/05-performance.md, adr/0008-performance-measurement.md. Re-read them against my answers, the code and the assignment. Anything unresolved or contradictory? If not, say the spec is ready for implementation. Do not change any files.

## Answer 5

Not quite. All five answers are in the spec and ADR-0008, and nothing contradicts them. Two details still break the new mechanisms, though, plus one wording point. Fix the first two and the spec is ready for implementation. I didn't change any files.

### Must fix

1. **`BEGIN`, `COMMIT` and `ROLLBACK` go through `Client.query` too.** Every booking and cancellation runs in a unit of work, so the preload also captures and times those statements. They have no table, which causes two problems:
   - **Attribution (FR-4, `specs/05-performance.md:64`):** a `COMMIT` with its WAL flush is real database time, and for writes it can be a large share. As written, it belongs to no module. Say that a statement without a table counts for the module of the other queries in the same transaction, or goes into a separate "transaction control" bucket that the summary shows.
   - **Replay (FR-5, `:65`; ADR D1, `adr/0008-performance-measurement.md:50`):** replaying "the captured queries in their original order" inside one transaction would replay the visit's own `COMMIT`. That ends the outer transaction early, the later writes are committed for real, and the final `ROLLBACK` does nothing. Say that the replay skips transaction-control statements (`BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`).

2. **The `"source"` condition breaks the app build** (FR-9, `:79`). `tsconfig.build.json` extends `tsconfig.json`, so it inherits `customConditions: ["source"]`. `tsc -p tsconfig.build.json` would then resolve the packages to their `.ts` sources and pull them into the build. With `rootDir: "src"` that's an error ("not under rootDir"), and even without it the packages would be compiled into the app's `dist`. Say that:
   - the build tsconfig resets `customConditions` to `[]`, so it uses the packages' `.d.ts` files;
   - the packages are built before the app, in `npm run build`, in `check` (where `build` runs last) and in the Dockerfile's build stage;
   - the E2E server in `test-all` runs `dist` and resolves `"default"`, so this order matters there too.

### Wording

3. **ADR C1 states my guess as fact** (`adr/0008-performance-measurement.md:41`). The `pg-pool` part is solid: under load, the query runs from another request's release callback. "Awaited Drizzle builders lose the repository frame" is what I expected, but I didn't verify it. Either check it once, or write "may lose". The `pg-pool` reason alone is enough for the decision.

### Checked and consistent

- **Table attribution:** Drizzle's `SELECT` with the `array_agg` subquery has `booking_seat` as its first `FROM`, but both tables belong to bookings, so the result is the same. Timing at `Client.query` keeps the connection wait separate.
- **Replay transaction:** a single rolled-back transaction lets the cancellation see the booking. The deferred FK on `idempotency_key` is never checked, which is fine for the plans.
- **Tolerance:** the new section is used the same way in FR-10, AC-9 and the threshold. The threshold is checked on the median by the report script, and FR-3, FR-10 and the ADR agree.
- **Source condition elsewhere:** tsconfig (`customConditions` works with `NodeNext`), dependency-cruiser's `conditionNames`, Vitest and Stryker (through its Vitest runner), and AC-8 on a clean checkout. One implementation note: in Vitest, setting `resolve.conditions` replaces the default conditions, so list them alongside `"source"`.
- **Earlier rounds:** everything still holds, and every assignment item maps to an FR or AC.

Once 1 and 2 are in (and 3 if you want it), the spec is ready for implementation.

## Prompt 6

> My answers:
>
> 1: Transaction-control statements (BEGIN, COMMIT, ROLLBACK, SAVEPOINT) count for the module of the other queries in the same transaction on the same connection, or, if there are none, for a separate "transaction control" bucket; the profile summary shows COMMIT time on its own line (FR-4, AC-3, ADR C1). The perf:explain replay skips them, so it stays inside its own transaction (FR-5, AC-4, ADR D1).
> 2: tsconfig.build.json resets customConditions to [], so the app build compiles against the packages' declarations; the packages are built before the app in npm run build (and so in check and before the E2E step of test-all) and in the Dockerfile's build stage (FR-9). Noted for implementation: Vitest's resolve.conditions replaces the defaults, so list them with "source".
> 3: ADR C1 now says Drizzle builders "may" lose the repository frame; the decision rests on the pg-pool reason.
>
> Files updated locally, not committed: specs/05-performance.md, adr/0008-performance-measurement.md. Re-read them against my answers, the code and the assignment. Anything unresolved or contradictory? If not, say the spec is ready for implementation. Do not change any files.

## Answer 6

Yes, the spec is ready for implementation. All three answers are in `specs/05-performance.md` and ADR-0008, and I found nothing unresolved or contradictory. I didn't change any files.

- **1. Transaction control:** statements are attributed by connection and transaction, with a separate bucket for the rest and `COMMIT` on its own line (FR-4 `:64`, AC-3 `:110`, ADR C1 `:41`). The replay skips them, so it stays inside its own transaction and never commits (FR-5 `:65`, ADR D1 `:50`). This works with the code: the unit of work holds one client from `pool.connect` for the whole transaction. So "the same connection" groups exactly that transaction's statements, and a plain query outside a transaction never sits between them.
- **2. Build:** `tsconfig.build.json` resets `customConditions`, so the app compiles against the packages' declarations (`:80`). The packages are built before the app in `npm run build`, and therefore in `check` and before the E2E step of `test-all`, and in the Dockerfile (`:81`). The `"source"` condition still keeps `typecheck`, `deps:check` and the tests working on a clean checkout (`:79`).
- **3. ADR C1:** it now says Drizzle builders "may" lose the frame, and the decision rests on the `pg-pool` reason.

Both files pass the Prettier check. They are still uncommitted, and ADR-0008 already says "accepted". The spec's commit (`d7f89fc`) called it a draft, so if you mark spec status anywhere, it's time to drop "draft" when you commit.
