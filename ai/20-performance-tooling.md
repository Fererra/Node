# 20 — Performance tooling implementation (Lab 5)

## Prompt

> Implement the measurement tooling of spec 05 (specs/05-performance.md: FR-1 to FR-6, NFR-1, NFR-2, NFR-5, NFR-6, the Load model, Expected statuses, Targets, Tolerance) as ADR-0008 decides, on the current branch lab5-performance. Read first: specs/05-performance.md, adr/0008-performance-measurement.md, docs/architecture.md, standards/checks.md, standards/definition-of-done.md. The docs are the source of requirements; don't change them. If something is unclear, contradicts the code or blocks the work, stop and ask me instead of deciding.
>
> Not in this task: the move into packages/ (FR-8, FR-9), the fix and its threshold (FR-10), the after runs (FR-11), docs/perf/README.md and the analysis, ADR-0009, DEFENSE.
>
> Scope:
>
> 1. PERF_DATABASE_URL in .env.example (host port 55433) and in the scripts' check that refuses the same database as DATABASE_URL, TEST_DATABASE_URL or E2E_DATABASE_URL.
> 2. DB_POOL_MAX in the config (default 10), with a test in config.test.ts.
> 3. A Compose profile perf: the app image (1 CPU, 512 MB, database at postgres-perf:5432), its own PostgreSQL (2 CPU, 1 GB, host port 55433) and k6 from a pinned grafana/k6 tag, on one network; the existing dev services unchanged.
> 4. perf:data: the template database cinema_perf_template with all three kinds of migrations applied, the data from "Data" (fixed seed, dates relative to the run, idempotency keys, the premieres), the perf database recreated from it; --yes, prints the target; writes the counts, seats per booking, occupancy, the past/future split and a checksum without dates.
> 5. k6 scripts in perf/: the typical visit, the premiere, the capture visit, the staging read-only run; tags per endpoint; expected statuses as in the spec; summaryTrendStats with p(50), p(95), p(99), max.
> 6. perf:load (make load; --target=staging, make load TARGET=staging): the image with the short SHA and -dirty when the tree has changes, both as tag and GIT_SHA; three repeats of three steps and three premiere runs, the app stopped and the database recreated from the template (DROP DATABASE ... WITH (FORCE)) before each, /ready awaited; the report script producing the report from FR-3 into a folder given on the command line (e.g. docs/perf/baseline/), with the threshold check from FR-10 supported but off until a threshold is configured.
> 7. The preload (mounted under /app/perf, only for profile and explain) and perf:profile (make profile) as FR-4, and perf:explain as FR-5.
> 8. .gitignore for raw k6 output and CPU profiles (NFR-6); standards/checks.md is a doc, so tell me what to add there instead of editing it.
> 9. Tests for what can be tested without k6: the generator's counts and determinism on a temporary database, the query attribution by table, the skipping of transaction-control statements in the replay, the report script's medians, spread, tolerance and threshold on a fixed k6 JSON fixture.
>
> To check the tooling, you may run it once with shorter durations (a flag of your choice, documented as for checking only); those numbers are not a baseline and must not go into docs/perf/. Don't run anything against staging. Conventional commits, one logical step per commit, npm run test:all before each commit that touches code; don't push. At the end, report what you did, how long a full make load should take, what you couldn't check, and anything in the docs you think is wrong.

## Questions asked during the work

Before writing code I asked about two things the docs don't settle:

- **Premieres:** spec 05 "Data" lists 3 000 showtimes and, separately, 5 premieres. Answer: the premieres are 5 extra showtimes, 3 005 in total.
- **Transaction control in a multi-module transaction:** a bookings transaction also runs showtimes and seats queries through their ports. Answer: BEGIN, COMMIT and ROLLBACK count for the module of the first non-control statement of the transaction.

Docker Desktop wasn't running at the start; it was started before the first `test:all`.

## Answer

I've built all of the spec 05 measurement tooling on `lab5-performance` in 8 commits, not pushed. `npm run test:all` passed on the exact staged contents before every commit that touched code. Nothing was run against staging, and `docs/perf/` doesn't exist.

### What I did

| Commit    | Content                                                                                                                                                                                                                                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `d5b4aab` | `DB_POOL_MAX` (default 10, from 1 to 1000), passed through `buildApp`; tests in `config.test.ts`                                                                                                                                                                                                                                     |
| `a428443` | Compose profile `perf`: `app-perf` (1 CPU, 512 MB, database at `postgres-perf:5432`, host port 3300 only for `/ready` and `/version`), `postgres-perf` (2 CPU, 1 GB, port 55433), `grafana/k6:1.8.3`. Also `PERF_DATABASE_URL` in `.env.example`, and `perf/out/` plus `*.cpuprofile` in `.gitignore`. The dev service is unchanged. |
| `a3ea707` | `perf:data`: needs `--yes`, prints the target, and refuses if `PERF_DATABASE_URL` is the same database as one of the other three URLs or the template. It also prints the stats AC-1 asks for. Tested on two temporary databases with different "now" values.                                                                        |
| `8a5fcc8` | k6 scripts in `perf/`: typical (warm-up as its own uncounted scenario), premiere, capture, staging (GET only)                                                                                                                                                                                                                        |
| `2d7e336` | Report script with tests on fixed k6 JSON (medians, spread, tolerance, targets, the 1 % rule, threshold)                                                                                                                                                                                                                             |
| `c3e1ed9` | `perf:load` / `make load [TARGET=staging] [OUT=docs/perf/baseline]`. The FR-10 threshold is checked only when `perf/threshold.json` exists.                                                                                                                                                                                          |
| `d8fc721` | The preload, attribution and `perf:profile` / `make profile`                                                                                                                                                                                                                                                                         |
| `6606642` | `perf:explain`                                                                                                                                                                                                                                                                                                                       |

Generated data: 3 005 showtimes, 100 000 bookings, 38.6 % of seats taken, 50.0 % of bookings by the top 10 % of users, and the checksum without dates is identical across runs.

**Check flag:** `--quick` (on `perf:load` and `perf:profile`) shortens runs to 5 s warm-up plus 15 s measured, and the report is labelled as not a baseline. I ran it once each, writing only to `perf/out/`. All runs completed, every report section was filled, and the mark landed inside the CPU profile. `perf:explain` replayed all 30 captured queries, including the booking and its cancellation, with no failures. The last run was on the clean committed tree, and `/version` showed `6606642`.

**Choices of my own you may want to review:**

- k6 1.8.3 rather than 2.x, because I know the 1.x API.
- 8 genres; halls of 10 rows × 15 seats with the last 2 rows VIP; bookings created up to 14 days before the showtime.
- Premieres in halls 1–5, a day ahead, in a sixth slot of the day.
- "Sold out" time is the first moment a virtual user sees fewer than 2 free seats.
- `make load` calls `perf:data` without asking for `--yes` itself.
- `allowJs` in `tsconfig.json`, so the tests can import the `.mjs` scripts' types.

### How long a full `make load` takes

About **27–30 minutes**:

- 9 runs × (30 + 120 s, plus about 6 s of CPU sampling and container start), about 23.5 min
- 3 premiere runs at about 25 s each (sold out after about 18 s in the check)
- restarts at about 4 s each, `perf:data` about 40 s, image build 1–2 min

`make profile` is about 4 min and `perf:explain` about 1.5 min.

### What I couldn't check

- The staging run (you said not to). The script only passed `k6 inspect`, which loads it without sending requests. `STAGING_URL` comes from the environment or `.env`.
- Full-length durations; only `--quick` ran.
- `make` itself: there's no `make` on this machine, so I ran the npm scripts directly.
- A Linux host: there the output folders are opened up with `chmod 777` for the container users, which doesn't happen on Windows.
- The threshold check against a real baseline; it is covered only by unit tests.
- The profile skips the warm-up by timing: the mark is sent about 2 s after the warm-up should end.

### What to add to `standards/checks.md`

- **Test levels:** `scripts/perf/*.test.mjs` are in the `npm test` set, so Stryker runs them too. `test/pg/perf-data.pg.test.ts` is in `test:func` and adds about 30 s.
- **Commands:** `npm run perf:data -- --yes`, `make load` / `npm run perf:load` (with `TARGET=staging`, `OUT=…`, and `--quick` for checking only), `make profile`, `npm run perf:explain`. All are run by hand, never in CI.
- **Ignored output:** `perf/out/` and `*.cpuprofile` are ignored (NFR-6).
- **`docs/architecture.md`:** its Commands list should get the same perf commands.

### What I think is wrong or missing in the docs

1. **Spec, "Data":** should say the premieres are 5 extra showtimes (3 005 in total), as you decided. Without that, 3 000 versus 3 005 is ambiguous.
2. **FR-4:** should say a transaction's control statements go to the module of the first other statement. A bookings transaction also runs showtimes and seats queries, so "the module of the other queries" is ambiguous.
3. **ADR-0008:** says a full `make load` takes about 40 minutes; it's about 28.
4. **Spec:** doesn't say where the staging URL comes from for FR-6. I used `STAGING_URL`.
5. **FR-1 vs FR-3:** FR-1 requires `--yes`, but FR-3 has `make load` run `perf:data`. The spec should say that `make load` implies consent.
6. **"About 39 %" occupancy:** only holds because cancelled bookings hold no seats. That's true in the app, but the spec could say so.

The check run's numbers aren't a baseline, but one thing showed: `GET /movies` had a p95 of about 280 ms at 50 virtual users while every other endpoint stayed under 60 ms.

## Prompt 2

> The baseline showed that the typical scenario is far from its limits and the real bottleneck is the premiere: POST /bookings p50 ~290 ms there against 13 ms in the typical run, with 409s as slow as 201s. I updated the spec (committed): FR-4, FR-6, FR-10, Tolerance, AC-3, AC-5, AC-9. Please implement only these changes:
>
> 1. npm run perf:profile -- --scenario=premiere: one premiere run with the same image, limits, --cpu-prof and preload, writing profile-premiere.md (and .json) next to profile.md. It must also show what the waiting time consists of: connection wait at pool.connect, the pool's waiting count, and time spent waiting for row locks if the preload can see it (for example from pg_stat_activity wait events sampled during the run, or by timing statements); say what you used.
> 2. The premiere section of the load report: the median and spread over the three runs for the 201 and 409 latencies (p50, p95, p99, max), so FR-10 and AC-9 can use the premiere's median p95 and its tolerance.
> 3. The threshold check (FR-10) accepts either the typical 50-user step or the premiere as its scenario.
> 4. The staging report: drop the local environment lines (Compose, same machine, container limits) for --target=staging.
>
> Same rules as before: conventional commits, npm run test:all before each commit that touches code, don't push, don't run anything against staging, don't change docs. Report what changed.

## Answer 2

I made all four changes in 5 commits on `lab5-performance`. Nothing is pushed, docs are unchanged, nothing ran against staging, and `npm run test:all` passed before each commit.

| Commit    | Change                                                             |
| --------- | ------------------------------------------------------------------ |
| `96cbfe6` | (2) Premiere medians and spread in the load report                 |
| `cddec01` | (3) The FR-10 threshold works for the typical step or the premiere |
| `378618f` | (4) The staging report describes only the load generator           |
| `3af0444` | (1a) Row-lock wait sampler (`scripts/perf/pg-waits.mjs`)           |
| `37291c1` | (1b) `npm run perf:profile -- --scenario=premiere`                 |

### 1. Premiere profile

- **The run:** one premiere run, 100 users, with the same image, limits, `--cpu-prof` and preload as the typical profile. It writes `profile-premiere.md` and `profile-premiere.json` into `--out`.
- **The mark:** there's no warm-up, so the mark is sent as soon as the app is ready, before k6 starts. The first 2–3 seconds therefore have no requests, and the report says so.
- **`--quick`:** refused with `--scenario=premiere`, because a premiere run is already short.
- **Same sections as `profile.md`,** plus this run's 201/409 counts and sold-out times. Memory is shown every second instead of every 10 s.
- **What the waiting consists of** comes from three sources:
  - **The preload:** it times every `pool.connect`; the report also gives the total and the time per request.
  - **The pool's waiting count:** the preload samples it every 100 ms.
  - **Statement times at `Client.query`:** a table of the slowest statements by total time, with p50, p95 and max. Any wait for a row lock is included in these times.
- **Row-lock waits:** the preload only sees the pool, so `pg_stat_activity` is sampled from the host instead: every 50 ms on its own connection, recording the app's sessions by state and wait event. Lock waits (`wait_event_type = Lock`) are listed by event and by statement. These session times are estimates (number of samples × interval), and the report says so.

### 2. Load report, premiere section

After the per-run table there is a median (min–max) table over the runs: count, p50, p95, p99 and max for the 201s, the 409s and all `POST /bookings` together. `report.json` holds the same numbers as `premiereAggregate`.

### 3. Threshold

`perf/threshold.json` takes a `scenario`:

- `"typical"` (the default, so existing configs still work) with `endpoint` and `step`;
- `"premiere"` with `endpoint: "POST /bookings"` and `status`: `"all"` (the default), `"201"` or `"409"`.

The baseline median and the tolerance come from the same scenario, as the updated Tolerance rule says. A wrong endpoint, scenario or status is rejected.

### 4. Staging report

For `--target=staging` the environment section has only the staging `/version`, the machine k6 ran on, the k6 version and the host CPU load. The intro line says the run was GET-only against the public staging URL. Checked by regenerating the report from the existing staging run folder into a scratch folder.

### What I ran

One local premiere profile into `perf/out/` (a check, not a baseline):

- CPU was about 90 % of the app's one CPU;
- up to 157 requests waited for a connection, with a p50 wait of 107 ms at `pool.connect`;
- row-lock waits were only about 0.1 s of session time;
- about 3.7 sessions on average were "idle in transaction".

So in this run the premiere's waiting was mostly the queue for a pool connection, not row locks.

### For you to do

- **Premiere profile into docs/perf**, from a clean tree (the check run showed `/version` as `378618f-dirty`):
  `npm run perf:profile -- --scenario=premiere --out=docs/perf/baseline`
- **The committed baseline `report.json` has no `premiereAggregate` yet.** A premiere threshold with status 201 or 409 still works, because the medians are computed from the stored runs; status `"all"` needs the report regenerated (this also adds the new table to `report.md`):
  `node scripts/perf/report.mjs --run=perf/out/load-2026-12-04T07-40-44-057Z --out=docs/perf/baseline`
- **The staging report**, to apply the new environment section:
  `node scripts/perf/report.mjs --run=perf/out/staging-2026-12-04T12-07-19-003Z --out=docs/perf/staging`
