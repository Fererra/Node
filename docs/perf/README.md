# Performance: bottlenecks and the weakest module

Spec 05, ADR-0008. Numbers come from:

- `baseline/report.md` — `make load` on `c2b498c`: three repeats of 10 / 50 / 100 virtual users of the typical scenario, three premiere runs;
- `baseline/profile.md` — the 50-user typical step under the profiler, on `23f4642`;
- `baseline/profile-premiere.md` — one premiere run under the profiler, on `3cd3c6c`;
- `baseline/explain.md` — the plans of the capture visit;
- `staging/report.md` — the read-only control run on staging (`d71023f`).

The three local SHAs differ only by commits of reports in `docs/perf/`, so they measure the same code. All latencies are in ms; "(a–b)" is the spread over the repeats.

## The baseline in short

- **Typical load is far from the limits.** At 50 virtual users every endpoint meets its target with a wide margin (p95 6.9–23.6 against 200 / 500). From 10 to 100 users the request rate doubles twice (`GET /movies` 2.5 -> 12.3 -> 24.6 req/s) while p50 and p95 stay flat: nothing saturates. No unexpected statuses. The top 3 endpoints by p95 at 50 users are the same in every repeat (`POST /bookings`, `POST /bookings/:id/cancel`, `GET /me/bookings`).
- **The process is mostly idle at 50 users:** 27.1 % of its one CPU, event loop delay p99 1.85, no request ever waited for a connection (max 0 waiting).
- **The peak is where it breaks.** In the premiere, `POST /bookings` has p50 291.1 (280.9–296.5) and p95 369.6 (348.5–379.9), against 13.4 and 23.5 in the typical run — 20 times slower. A `409` is as slow as a `201` (p50 288.3 against 292.8), so the time goes to waiting, not to the work.
- **Staging** answers every read with p50 63–66 and p95 81–105: the same ~60 ms on every endpoint is the network round trip to Frankfurt, not the app. It meets the read targets, with the seat map included.

## Top 3 bottlenecks

### 1. At the peak, requests queue for a database connection

| Measure (premiere)                        | Value                                            |
| ----------------------------------------- | ------------------------------------------------ |
| `POST /bookings` p50 / p95, all responses | 291.1 / 369.6 (typical 50 users: 13.4 / 23.5)    |
| Connection wait at `pool.connect`         | p50 105.3, p95 199.5, max 283.8                  |
| Requests waiting for a connection         | mean 105.5, max 162 (pool size 10)               |
| Connection acquisitions                   | 12 517 for 3 362 requests: 3.7 per request       |
| Row-lock waits seen by the server         | about 0.1 s of session time (0.9 %)              |
| App sessions "idle in transaction"        | 3.86 on average                                  |
| Process CPU                               | 90.3 % of its one CPU; event loop delay p99 58.8 |

The waiting is the queue for one of the 10 pool connections, not row locks. It is made worse in three ways:

- every statement outside a transaction takes its own connection from the pool, so a seat map (5 statements) queues 5 times;
- with the CPU nearly full, a transaction's connection sits "idle in transaction" (3.86 of the 10 on average) while the event loop is busy, so fewer connections are free;
- the seat map, the booking and the cancellation each look up the showtime through `showtimes.getByIds`, which also fetches the movie title and the hall number (3 statements) that none of them uses.

Where: the `bookings` module's read and write paths (seat map, booking, cancellation), the pool size (shared configuration), and the CPU (bottleneck 2).

### 2. CPU per request goes to the ORM and to logging, not to our code

| Measure                                                      | Typical, 50 users         | Premiere               |
| ------------------------------------------------------------ | ------------------------- | ---------------------- |
| Process CPU                                                  | 27.1 % of one CPU         | 90.3 %                 |
| `drizzle-orm` self time per request                          | 0.617                     | 0.720                  |
| Our code per request (`bookings`, the largest module)        | 0.046                     | 0.115                  |
| Garbage collector per request                                | 0.134                     | 0.421                  |
| Native writes (`writev`, `writeFileUtf8`, `writeUtf8String`) | 3.0 s of 32.3 s CPU (9 %) | 1.7 s of 12.3 s (14 %) |

Query building in Drizzle (`is()` alone: 1.1 s in the typical profile) and two synchronous log lines per request (pino to stdout) cost more than all of our modules together. At the peak this is what fills the one CPU, and through the event loop delay it makes bottleneck 1 worse.

Where: shared (the ORM, the request logger), not a module.

### 3. Chatty cross-module lookups, each planned from scratch

| Measure                                             | Value                                                                           |
| --------------------------------------------------- | ------------------------------------------------------------------------------- |
| Statements per request                              | seat map 5; booking 8 + `BEGIN` / `COMMIT`; cancellation 7 + `BEGIN` / `COMMIT` |
| The showtime -> movie -> hall lookup                | repeated in the seat map, the booking and the cancellation                      |
| Those three lookups at the premiere                 | the top 3 statements by total time: 22.6 + 17.2 + 16.5 s of 125.5 s             |
| Planning against execution (no prepared statements) | `GET /movies` 1.245 / 0.330; showtimes of a movie 0.483 / 0.114                 |

The booking and cancellation counts were corrected from the statement capture of `test/pg/query-counts.pg.test.ts` on the code before the fix, with the user lookup included (first written as 9 and 6).

Every statement is fast on its own (all plans under 1.2 ms, no sequential scan of a large table), but each one is a separate round trip and a separate plan; at the peak, each one also waits for the pool (bottleneck 1).

Where: the `bookings` module's use of its ports, and Drizzle's unprepared queries.

### Noted, not in the top 3

- `GET /me/bookings` is the most expensive read query (1.107 ms for a user with 41 bookings): its `array_agg` subquery runs once per booking. It grows with the user's history; with 10 % of users making half of the bookings, these are the heavy users.
- `GET /movies` has the fastest p95 (6.9) but the tail grows with load: p99 24.2 -> 43.5 -> 71.6 at 10 / 50 / 100 users.
- `booking_showtime_id_idx` (Lab 4) isn't used by any query of the visit: the seat map uses the primary key of `booking_seat`. It costs writes and serves nothing yet.

## The weakest module (FR-7)

From the typical 50-user profile and the load report; a criterion a module can't have is skipped.

| Module    | p95 against the target (worst endpoint)       | Database ms / request                  | CPU ms / request | Worst on |
| --------- | --------------------------------------------- | -------------------------------------- | ---------------- | -------- |
| bookings  | **5.8 %** (`GET /me/bookings` 11.6 / 200)     | 0.959 (0.579 + 0.052 + `COMMIT` 0.328) | **0.046**        | 2 of 3   |
| movies    | 3.5 % (`GET /movies` 6.9 / 200)               | **1.089**                              | 0.005            | 1 of 3   |
| showtimes | 3.9 % (`GET /movies/:id/showtimes` 7.7 / 200) | 0.717                                  | 0.028            | 0        |
| seats     | — (no routes)                                 | 1.005                                  | 0.008            | 0 of 2   |
| users     | — (no routes)                                 | 0.140                                  | 0.002            | 0 of 2   |

**The weakest module is `bookings`.** The premiere confirms it: the only path that breaks under the peak is `bookings`' seat map and booking, and the top 2 of its causes (bottlenecks 1 and 3) are in how `bookings` uses its ports and connections. It moves into a library (ADR-0009).

## The fix (FR-10)

The top bottleneck is the queue for connections at the peak. The fix starts inside `bookings`, so its effect can be measured on its own:

- a lean port to `showtimes` that returns only what `bookings` needs: `ShowtimesPort.getSlot(id)` returns `{ id, startsAt, hallId }` or `null`, one statement on `showtime` without the movie and hall lookups (ADR-0009). The seat map, the booking and the cancellation use it; only `GET /me/bookings`, which shows the movie title, keeps `getByIds`;
- measured after the move, before any change to shared configuration; the pool size and the request logging are changed only if the numbers show the lean port isn't enough.

Statements per request, counted by `test/pg/query-counts.pg.test.ts` (the user lookup and `BEGIN` / `COMMIT` included):

| Request                     | With `getByIds` | With `getSlot` |
| --------------------------- | --------------- | -------------- |
| `GET /showtimes/:id/seats`  | 5               | 3              |
| `POST /bookings` (`201`)    | 10              | 8              |
| `POST /bookings/:id/cancel` | 9               | 7              |

The threshold goes on the premiere's median p95 of `POST /bookings`: below 369.6 minus the tolerance `max(31.4, 37.0)` = 37.0, so below 332.6. It is in `perf/threshold.json` (all responses, against `baseline/report.json`), so `make load` fails if it is not met; a test in `scripts/perf/report-lib.test.mjs` checks that it comes out as 332.6 and that `after-move/` (363.6) doesn't meet it. The test that fails if the cause returns is the FR-10 block of `test/pg/query-counts.pg.test.ts`: the seat map must run exactly 3 statements, the booking 8 and the cancellation 7.

The lean port alone did not meet the threshold (`after-lean-port/`, against `after-move/`). It cut the work per request: in the premiere profile, CPU 3.55 -> 2.86 ms per request, connection acquisitions 3.73 -> 2.57 per request, throughput 251 -> 311 requests/s. But the premiere's median p95 of `POST /bookings` is 395.1 (358.1–416.5), not below 332.6. A booking still takes two connections, one for the user lookup and one for the transaction, and waits for each about as long as before (connection wait p50 108.3 against 102.3), because Node is still CPU-bound (89.2 % of its one CPU). The next step is therefore prepared statements, not the pool size or the logging:

- the pool is not the limit, Node is: the server sees 5.44 app sessions idle and 3.77 idle in transaction on average while 92.7 requests wait, so connections are free but the event loop doesn't get to hand them out; more connections would add sessions that wait for the same CPU;
- the logging is small: pino is 0.14 s and the synchronous stdout write (`writeFileUtf8`) about 0.18 s of the run's 10.7 s CPU;
- `drizzle-orm` is the largest CPU item, 2.07 s of 10.7 s, most of it building SQL on every call (`is` 0.52 s, `buildQueryFromSourceParams` 0.30 s). A prepared statement is built once and then only gets its values, and it is also parsed and planned once per connection on the server (bottleneck 3).

## Audit (AC-10)

Filled in after `after-move/` and `after-fix/`.

| Conclusion                                            | After the move | After the fix | Confirmed? |
| ----------------------------------------------------- | -------------- | ------------- | ---------- |
| Typical load doesn't saturate; the move costs nothing |                |               |            |
| The peak's latency is the pool queue, not locks       |                |               |            |
| Fewer statements per request shorten the queue        |                |               |            |
| CPU goes to the ORM and logging, not our code         |                |               |            |
