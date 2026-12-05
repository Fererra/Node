# 24 — The write-latency regression after the fix (Lab 5, FR-10 / AC-9)

## Prompt

> Lab 5, FR-10 / AC-9. Find and fix a write-latency regression; nothing else. Read: specs/05-performance.md (AC-9), ai/22-performance-fix.md, ai/23-performance-fix-prepared.md, docs/perf/after-move/report.md, docs/perf/after-fix/report.md, docs/perf/after-fix/profile.md, docs/perf/after-move/profile.md.
>
> Facts:
>
> - docs/perf/after-fix (code bb1e926, ai/22 + ai/23): the premiere threshold is met (305.4 < 332.6), but at 50 VUs POST /bookings p95 per repeat is 15.4 / 100.5 / 101.6 ms and cancel 13.7 / 101.8 / 100.4 (baseline median 23.5 and 23.6, tolerance about 29). At 10 VUs repeat 2: POST p95 1003 ms, max 1653 ms. Reads (seat map, /movies, /me/bookings) are fine in every repeat. Bad and good steps alternate, so a single short run can miss it.
> - A/B on the same machine an hour later: the after-move code (4ae3f1d) gives POST p95 30.1 / 19.3 / 19.9 and cancel 29.3 / 17.8 / 17.3 at 50 VUs. So the environment is fine and the regression is in ai/22 or ai/23.
> - Typical profile, COMMIT ms per request: after-move 0.37, after-lean-port (ai/22 only) 0.71, after-fix 0.99.
> - PostgreSQL logs of the after-fix run: no deadlocks, no ERROR, no prepared-statement errors; checkpoints the same as in the A/B run. So it is not retries after 40001/40P01.
>
> Do:
>
> 1. Localize first, then fix. Bisect with the typical 50-user profile (npm run perf:profile, no --out; it records every statement at Client.query) on 4ae3f1d, ac159f5 (end of ai/22), 43e2136 (unit-of-work refactor only) and HEAD; run each at least twice, because the regression comes in episodes. Compare per-statement latency (especially COMMIT, BEGIN, the inserts and the booking/cancel statements) and connect wait. You may add temporary instrumentation, but don't commit it.
> 2. Hypotheses to check, not to assume: the connection is released late or held across something slow in withConnection; COMMIT or BEGIN wait on something on the client side (event loop, pg's write path, a flush); a named prepared statement on the pool session (outside the unit of work) interacts with a connection that is in a transaction; a generic plan of a prepared statement after 5 executions (check with EXPLAIN on a prepared statement, plan_cache_mode); the per-connection Drizzle instances in the WeakMap.
> 3. Fix the cause with the smallest change that keeps the premiere gain (prepared statements and getSlot stay, unless the cause is in them). Add a test that fails if the cause returns, if it can be tested.
> 4. Show the effect with perf:profile (typical, at least twice; and once --scenario=premiere) against 4ae3f1d: write latency in the typical step back to after-move's level, premiere CPU per request still about 2.5 ms. No full perf:load, nothing into docs/perf/, nothing against staging, no push. While you measure, nothing else may run on the machine (no tests, no builds in parallel).
> 5. npm run test:all and npm run mutation must pass.
>
> Commits: Conventional Commits, small. Report for ai/24-write-latency-regression.md: the bisect results with numbers, the cause and the evidence, the fix, the profile numbers before and after, tests, the commit list, open questions.

## Answer

**Stopped before a fix, on request.** Step 1 (the bisect) and part of step 2 are done; steps 3–5 are not. No code changed, and nothing went into `docs/perf/`. Nothing ran against staging, and nothing is pushed.

- **The 100 ms plateau isn't reproduced.** No run showed the ~100 ms plateau of `docs/perf/after-fix` (or the ~1 s one at 10 VUs). That covers 9 typical profiles and 2 runs that step 10 → 50 → 100 VUs on one app, with and without the preload.
- **The two kinds of slow COMMIT.** COMMIT is slow in two different ways (below). One is clearly the machine. The other, episodes at 10–18 ms, is more frequent on the commits after 4ae3f1d, but 2–3 runs per commit do not prove it.
- **The cause is not found.** So there is no fix, no test, and no before/after profile.

### Setup

- **Machine.** The other project's containers (`event-service-*`, idle) were stopped for the measurements, with your approval. Nothing else ran during a run.
- **Each profile.** `npm run perf:profile` (no `--out`) on a detached checkout of the commit, so the image, `perf:data` and the preload were the same as in `make profile`. The raw output is in `perf/out/` (git-ignored).
- **The HEAD runs.** The tree was at `80cfc77`, whose code is the same as `bb1e926` (only docs since).
- **The analysis.** Temporary scripts, not committed, read the preload's records after the mark. They give per-statement latency, the COMMIT histogram over time, and connect waits. The k6 endpoint p95s come from `k6-summary.json`.

### Bisect: typical, 50 VUs, profiler on

Latencies are in ms. "COMMIT ms / request" is the sum of COMMIT time divided by the requests, as in `profile.md`.

| Run        | COMMIT ms / request | COMMIT mean / p95 / max | COMMITs 10–20 ms | COMMITs ≥ 50 ms | POST `/bookings` p95 | cancel p95 | connect wait p95 / max |
| ---------- | ------------------- | ----------------------- | ---------------- | --------------- | -------------------- | ---------- | ---------------------- |
| 4ae3f1d #1 | 0.28                | 3.01 / 5.41 / 119.6     | 2                | 2               | 18.1                 | 15.6       | 0.21 / 29.7            |
| 4ae3f1d #2 | 0.42                | 4.54 / 5.54 / 221.6     | 0                | 5               | 18.7                 | 17.8       | 0.23 / 21.7            |
| ac159f5 #1 | 0.35                | 3.62 / 5.43 / 208.1     | 1                | 4               | 16.0                 | 13.8       | 0.21 / 23.7            |
| ac159f5 #2 | 0.57                | 5.60 / 13.63 / 233.0    | 61               | 7               | 20.8                 | 16.2       | 0.17 / 14.9            |
| 43e2136 #1 | 0.58                | 6.03 / 15.42 / 222.5    | 120              | 5               | 22.9                 | 22.9       | 0.19 / 60.3            |
| 43e2136 #2 | 0.55                | 5.52 / 15.72 / 207.5    | 116              | 3               | 23.7                 | 18.9       | 0.19 / 14.8            |
| HEAD #1    | 0.31                | 3.31 / 5.31 / 239.1     | 2                | 3               | 14.6                 | 13.2       | 0.19 / 14.0            |
| HEAD #2    | 0.59                | 6.13 / 16.01 / 208.2    | 155              | 1               | 23.7                 | 22.7       | 0.22 / 12.1            |
| HEAD #3    | 0.37                | 3.78 / 5.67 / 215.1     | 2                | 3               | 15.4                 | 13.6       | 0.22 / 14.6            |

The other statements are the same in every run:

| Statements                                             | p95 (ms) | max (ms) |
| ------------------------------------------------------ | -------- | -------- |
| `BEGIN`                                                | 0.8–1.3  | under 22 |
| inserts (`idempotency_key`, `booking`, `booking_seat`) | 1.1–1.7  | —        |
| cancel's update and delete                             | 0.8–1.6  | —        |
| user lookup, showtime slot                             | 1.3–1.7  | —        |

- **Connect wait** p50 is 0.03–0.05 ms in every run.
- **Event loop delay** p99 is 1.4–1.9 ms.
- **CPU per request** (profiler on) is 4.2–5.6 ms, with no pattern by commit.

Per commit: COMMIT ms / request 0.28–0.42 on 4ae3f1d, 0.35–0.57 on ac159f5, 0.55–0.58 on 43e2136, 0.31–0.59 on HEAD. The ranges overlap. In none of these runs is POST or cancel p95 near 100 ms. Every run stays within the baseline's tolerance (about 29).

### Two kinds of slow COMMIT

**1. ~200 ms stalls of one WAL flush, on several connections at once.** The slow COMMITs of different connections start at different times but end at the same instant:

| Run        | Starts (s)               | Durations (ms)        | End (s)                  |
| ---------- | ------------------------ | --------------------- | ------------------------ |
| HEAD #1    | 96.705 / 96.767 / 96.863 | 239.1 / 179.0 / 84.2  | 96.944 / 96.946 / 96.947 |
| 4ae3f1d #2 | 74.671 / 74.672 / 74.678 | 221.6 / 221.0 / 216.1 | 74.893 / 74.893 / 74.894 |

That is one flush of the WAL to disk taking about 200 ms on the server. It happens 1–7 times per run on **every** commit, 4ae3f1d included, so it is noise from the machine (Docker's disk), not the regression. It is what makes "COMMIT ms / request" jump between runs of the same commit.

**2. Episodes of tens of seconds where COMMIT runs at 10–18 ms instead of 2–4 ms.**

- **When they happen.** The 10–20 ms column above shows them.
  - ac159f5 #2: 90–120 s.
  - 43e2136 #1: 60–110 s; #2: 0–50 s.
  - HEAD #2: 0–50 s.
  - Never on 4ae3f1d (0 of 2 runs). Among the later commits, 4 of 7 runs had an episode.
- **What is slow.** During an episode, only COMMIT is slow. `BEGIN`, the inserts and the reads keep their usual latency, and connect wait stays under 0.25 ms at p95.
- **What it costs.** It accounts for the higher POST and cancel p95 in those runs: 20.8–23.7 against 14.6–18.7.
- **On the server.** It is time to make the WAL durable. `pg_stat_activity` sampled every 100 ms shows the active sessions waiting almost only on `WalSync`: 79 of 96 waits in the stepped run with the preload, 141 of 154 without it.

The pattern points at the commits after 4ae3f1d, but with 2–3 runs per commit it is not proof. It also does not explain a plateau at ~100 ms.

### 10 → 50 → 100 VUs on one app

`perf:load` runs the three steps of a repeat on one app process and one copy of the database. A profile starts at 50 VUs on a fresh app. So I ran HEAD the way a repeat runs, with a temporary driver that reuses the perf scripts:

- **With the preload:** the profile image, k6 typical 30 s warm-up + 120 s per step.
- **Without the preload or the profiler:** the image of `make load`, only k6 and the sampler.
- **In both:** `pg_stat_activity` sampled every 100 ms.

| HEAD, one app | VUs | COMMIT p50 / p95 | POST `/bookings` p95 / max | cancel p95 | `GET /me/bookings` p95 |
| ------------- | --- | ---------------- | -------------------------- | ---------- | ---------------------- |
| with preload  | 10  | 10.08 / 17.99    | 26.5 / 226.9               | 22.6       | 9.3                    |
| with preload  | 50  | 2.50 / 5.82      | 15.5 / 218.4               | 16.3       | 10.1                   |
| with preload  | 100 | 2.14 / 15.47     | 24.4 / 82.1                | 21.0       | 11.2                   |
| plain         | 10  | —                | 20.7 / 97.3                | 33.9       | 8.6                    |
| plain         | 50  | —                | 26.9 / 130.8               | 24.6       | 10.3                   |
| plain         | 100 | —                | 25.8 / 157.0               | 24.6       | 11.0                   |

- **No plateau** at 100 ms or 1 s in either run.
- **Above after-move, below the plateau.** The plain run is a few ms above after-move's load (POST p95 19.3 at 50 VUs), but far from the plateau. The cancel p95 of 33.9 at 10 VUs comes from few requests: 0.15 per second in the load mix.
- **COMMIT at 10 VUs** is slower than at 50 (p50 10 ms against 2.5): with little traffic, each commit flushes the WAL on its own, without group commit.

### The hypotheses

| Hypothesis                                                                          | Status                  | Evidence                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The connection is released late, or held across something slow, in `withConnection` | Ruled out in these runs | Connect wait p95 ≤ 0.23 ms, max ≤ 60 ms, waiting requests ≈ 0. No session was ever `idle in transaction` for more than 20 ms in about 8000 samples. No lock waits. In the code, `release()` follows the transaction's promise immediately (`finally`).                          |
| COMMIT / BEGIN wait on the client side (event loop, pg's write path, a flush)       | Ruled out in these runs | `BEGIN` p95 ≤ 1.3 ms everywhere. Event loop delay p99 under 2 ms. The slow COMMITs are on the server (`WalSync`), and the ~200 ms ones end together on several connections. pg sets `setNoDelay(true)` and corks/uncorks the extended-protocol messages of one query.           |
| A named statement on the pool session interacts with a connection in a transaction  | Ruled out in these runs | That would show as lock waits or sessions idle in transaction; there were none. pg-pool hands out only idle clients.                                                                                                                                                            |
| Retries after `40001` / `40P01`                                                     | Ruled out               | Your log check. In these runs, no statement in the records ended with an error.                                                                                                                                                                                                 |
| Checkpoints during the measurement                                                  | Ruled out               | PostgreSQL's log shows checkpoints only at `perf:data` and the copy from the template, before the mark. None during measurement.                                                                                                                                                |
| The write statements changed in ai/23                                               | Ruled out               | `git diff 4ae3f1d bb1e926` of `drizzle-bookings.repository.ts`: the same SQL text. Only the values are bound through `sql.placeholder` (`status` is now a literal in the prepared text).                                                                                        |
| A generic plan after 5 executions                                                   | Not checked             | No `EXPLAIN EXECUTE` / `plan_cache_mode` test yet. The reads that would show a bad plan (seat map, taken seats, seats by ids) keep their latency in every run, and the writes are single-row inserts or lookups by primary key.                                                 |
| The per-connection Drizzle instances in the `WeakMap`                               | Not checked             | I didn't measure how often the pool replaces a connection, or whether a new instance and the re-parse of its statements cost anything.                                                                                                                                          |
| More WAL per commit (full-page images from hint bits)                               | **Open**                | `data_checksums` is `on` (the PostgreSQL 18 default), so the first hint-bit write to a page after a checkpoint writes a full-page image to WAL. A run that read more fresh pages would make every COMMIT flush more WAL. This would fit episode type 2, but it is not measured. |

### What is open

1. **The plateau itself.** It has not been seen since the after-fix load. Its shape (p95 ≈ 100 ms at 50 VUs, ≈ 1 s at 10 VUs) scales with the time between write requests. That looks like a write waiting for the next write, more than like a slow disk. If it shows again, the run to look at is a load repeat, not a profile.
2. **Whether the type-2 episodes depend on the code:** 0 of 2 runs on 4ae3f1d against 4 of 7 on the later commits. That needs more runs per commit.
3. **Generic plans and the per-connection instances** (the table above).

### The A/B I proposed next

On the plain image (no preload, no profiler), one app per run, 10 → 50 VUs on it, as a repeat of `perf:load` runs:

- **The runs:** 4ae3f1d against HEAD, twice each, alternating, about 28 minutes in all.
- **Sampled per step:** besides k6 and `pg_stat_activity` every 100 ms, the server's counters every second:
  - `pg_stat_wal`: records, full-page images, bytes;
  - `pg_stat_io` for WAL: writes, fsyncs;
  - `pg_stat_database.xact_commit`.
- **The comparison:** WAL bytes and full-page images per commit, and WAL fsyncs, between the two commits.
- **What it decides:** if HEAD writes more WAL per commit, the cause is in what the new code reads or writes, and the plans of the prepared statements are next. If not, the episodes are the disk, and the plateau needs a load repeat.
- **Memory:** run one commit per call, not in a chain.

The first try at this A/B was stopped by Claude Code because the system ran low on memory (about 4 GB of 16 GB free afterwards). That was during the 10-VU step on 4ae3f1d, so it has no result. The leftover k6 and app containers were removed, and the repo went back to `lab5-performance` with a clean tree.

### Tests, mutation and commits

- **Tests and mutation.** `npm run test:all` and `npm run mutation` were not run: no code changed.
- **Instrumentation.** The temporary instrumentation (the analysis scripts and the stepped driver with the samplers) lives outside the repository and is not committed.
- **Commit:** only this report:

```
docs(ai): write latency investigation, not reproduced in profiles
```

### Stopped here

> Don't resume. Stop here and write ai/24-write-latency-regression.md with the prompt and your report so far (the table, the two kinds of slow COMMIT, what is ruled out, what is open, the A/B you proposed). No code changes. Commit it: docs(ai): write latency investigation, not reproduced in profiles. Don't push. I'll rerun the full load in clean conditions first; if the regression shows again, you'll continue with the WAL A/B in a new session.
