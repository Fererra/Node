# 22 — The fix of the top bottleneck (Lab 5, FR-10)

## Prompt

> Lab 5, step FR-10: fix the top bottleneck. Read first: specs/05-performance.md (FR-10, AC-9), adr/0009-bookings-library.md, docs/perf/README.md ("Top 3" and "The fix"), docs/perf/baseline/profile-premiere.md, docs/perf/after-move/profile-premiere.md, standards/checks.md.
>
> Context. At the premiere peak requests queue for a pool connection (connect wait p50 about 105 ms, up to 162 waiting, about 3.7 acquisitions per request). Part of the cause: ShowtimesPort.getByIds returns movieTitle and hallNumber, so every call runs 3 statements (showtime, movie, hall), but listShowtimeSeats, book and cancel use only id, startsAt and hallId. Only listMine needs movieTitle.
>
> Do:
>
> 1. A lean method on ShowtimesPort in packages/bookings (for example getSlot(id) or getSlotsByIds(ids), returning { id, startsAt, hallId }); pick the name and shape, and explain why. listShowtimeSeats, book and cancel use it; listMine keeps getByIds. The app side (src/modules/showtimes: service and both repositories, drizzle and in-memory) implements it with one statement on showtime and no movie or hall lookup. Keep the module rules (dependency-cruiser) and the library's contract typed; update the fakes in packages/bookings/test/application.
> 2. Expected effect: the seat map goes from 5 statements to 3; book and cancel run two fewer each. Check this with the statement capture in test/pg/query-counts.pg.test.ts: add a test that the seat map runs exactly 3 statements and that book and cancel run the counts you measure after the change (write the before and after counts in your report). This is the FR-10 test that fails if the cause returns.
> 3. perf/threshold.json, in the format described in scripts/perf/report.mjs:
>    { "scenario": "premiere", "endpoint": "POST /bookings", "status": "all", "baseline": "docs/perf/baseline/report.json" }
>    Check with a unit test or by running the report script on docs/perf/after-move that the limit comes out as 332.6 ms and that after-move does NOT meet it (363.6 ms), so the check is real.
> 4. Update the docs that describe ShowtimesPort or the statement counts (grep: ADR-0009, docs/architecture.md, docs/perf/README.md "The fix"), docs before code in the commit order. Do not touch the audit section of docs/perf/README.md and do not write after-fix numbers: I measure them myself.
> 5. Run npm run test:all and npm run mutation; coverage and mutation thresholds must hold. You may run `npm run perf:load -- --quick` only to check that the threshold check runs; never a full run and never into docs/perf/.
>
> Do not change the pool size, logging or other shared settings: the README says those change only if the after-fix numbers show the lean port isn't enough. Do not push, do not run anything against staging.
>
> Commits: Conventional Commits, small, docs first. At the end, a report for ai/22-performance-fix.md: what changed and why, statement counts before and after for the seat map, book and cancel, test and mutation results, the list of commits, and open questions.

## Answer

The fix is in 9 commits on `lab5-performance`, not pushed. The docs come first, then the code, the tests and the threshold. The pool size, logging and other shared settings are unchanged. Nothing ran against staging.

- `npm run test:all` is green.
- Coverage thresholds hold.
- Mutation score: **94.64 %** (break threshold 80).
- With the lean port, the seat map runs 3 statements instead of 5, and the booking and the cancellation each run 2 fewer.

### What changed and why

**The port.** The library's `ShowtimesPort` has a new method:

```ts
getSlot(id: string): Promise<ShowtimeSlot | null>;
// ShowtimeSlot = { id: string; startsAt: Date; hallId: string }
```

`ShowtimeSummary` now extends `ShowtimeSlot` with `hallNumber` and `movieTitle`. Both types are exported from `@cinema/bookings`.

Why this name and shape:

- **One id, not a list.** The seat map, the booking and the cancellation each need exactly one showtime. Before, each of them wrapped the id in an array and destructured `[showtime]` back out. A batch `getSlotsByIds` would have no caller. `listMine` is the only list case, and it needs the movie title, so it keeps `getByIds`.
- **`null` for a missing showtime.** This matches `UsersPort.getById` and `BookingsRepository.getById` in the same library.
- **"Slot"** is the word ADR-0009 already uses: "a lean method for the slot of a showtime (id, start, hall)". The name says it is only when and where, not the movie.

**The library** (`packages/bookings`):

- `listShowtimeSeats`, `book` and `cancel` call `showtimes.getSlot(id)`.
- `listMine` keeps `getByIds`.
- The fake `ShowtimesPort` in the tests returns only `{ id, startsAt, hallId }` from `getSlot`, so a use of the movie or the hall would show up.
- A new FR-10 block checks that each of the three methods calls `getSlot` exactly once with the showtime id and never calls `getByIds`.

**The app side** (`src/modules/showtimes`):

- `ShowtimesRepository.getById(id)`: one `select … from "showtime" where id = $1` in Drizzle, and a lookup with `structuredClone` in memory.
- `ShowtimesService.getSlot(id)` uses it and doesn't call the movies or seats ports.
- `ShowtimeSlot` is exported from the module's `index.ts`.
- The `bookings` wiring didn't change: the app passes `showtimes.service`, which satisfies the extended port structurally.
- New tests: the in-memory `getById` (returns a copy; `null` for an unknown id), and the service's `getSlot` (returns the slot, `null` for an unknown id, no calls to movies or seats).

**Module rules.** `npm run deps:check` reports no violations (121 modules, 308 dependencies). The library still imports only `@cinema/kernel` and `node:*`.

### Statement counts

These are from the statement capture in `test/pg/query-counts.pg.test.ts`, counting every `db query` line of the request, with the user lookup and `BEGIN` / `COMMIT` included. "Before" was measured on the code before the change, with a temporary version of the new tests that printed the statements.

| Request                     | Before (`getByIds`) | After (`getSlot`) | Statements removed     |
| --------------------------- | ------------------- | ----------------- | ---------------------- |
| `GET /showtimes/:id/seats`  | 5                   | 3                 | `movie`, `cinema_hall` |
| `POST /bookings` (`201`)    | 10                  | 8                 | `movie`, `cinema_hall` |
| `POST /bookings/:id/cancel` | 9                   | 7                 | `movie`, `cinema_hall` |

After the change, the statements are:

- **Seat map:** showtime slot, taken seats, hall seats.
- **Booking:** user, `BEGIN`, claim key, showtime slot, seats, booking, booking seats, `COMMIT`.
- **Cancellation:** user, `BEGIN`, booking with its seat ids, showtime slot, update booking, free seats, `COMMIT`.

**The FR-10 test.** A new block in `test/pg/query-counts.pg.test.ts` checks the three requests on PostgreSQL:

- the seat map runs exactly 3 statements, the booking 8 and the cancellation 7;
- each request has exactly one statement `from "showtime"` and none `from "movie"` or `from "cinema_hall"`.

The cancellation test makes its booking inside the same app under a different request id, so only the cancel's statements are counted.

The AC-12 assertions in the same file changed with the counts: the seat map from 5 to 3, the booking from 10 to 8. The "1 vs many" comparison still holds.

**The test fails if the cause returns.** I put back the old `bookings.service.ts` temporarily and ran the file: the 3 FR-10 tests and the 2 AC-12 count tests failed. Then I restored the file.

### The threshold

`perf/threshold.json`:

```json
{
  "scenario": "premiere",
  "endpoint": "POST /bookings",
  "status": "all",
  "baseline": "docs/perf/baseline/report.json"
}
```

A new unit test in `scripts/perf/report-lib.test.mjs` reads the committed files:

- the config;
- `docs/perf/baseline/report.json`;
- `docs/perf/after-move/report.json`.

It checks:

- the config is exactly the object above;
- the limit is **332.6 ms**: baseline median p95 369.56 minus the tolerance 36.96;
- after-move's median p95 is **363.6 ms**;
- after-move does **not** meet the threshold (`met: false`).

The other `buildReport` tests pass their own `thresholdFile`, so the new `perf/threshold.json` doesn't change them.

**`npm run perf:load -- --quick`:** the threshold check runs. The report's "Threshold (FR-10)" section reads "median p95 816.0 must be below 369.6 - 37.0 = 332.6 ms: not met". `perf:load` then printed "the threshold … is not met (816.0 >= 332.6 ms)" and exited with code 1, as FR-3 asks. The 816.0 ms is not a measurement of the fix: a quick run has 5 s of warm-up and 15 s of measurement, and the tree was dirty (this file was uncommitted). It only shows that the check is wired in. It wrote nowhere in `docs/perf/`, because without `--out` the report stays in its run folder under `perf/out/`, which git ignores.

### Docs

These were committed before the code.

- **ADR-0009:** the "Ports" item names `getSlot(id)`, its shape, `null` for a missing showtime, and why it takes one id. `getByIds` is now used only by `GET /me/bookings`.
- **`docs/architecture.md`:** a new row in the cross-module ports table, `showtimes.getSlot(id)` → `{ id, startsAt, hallId }` or `null`. The `getByIds` row notes that since Lab 5 only `GET /me/bookings` uses it.
- **`docs/perf/README.md`, "The fix":**
  - it names `getSlot` and which requests use it;
  - a table of statements per request, with `getByIds` against with `getSlot`;
  - where the threshold lives and the test that checks it;
  - the FR-10 test.

  No after-fix latencies; "Top 3" and the audit section are untouched.

- **`docs/mutation.md`:** a section with the score after the fix.

### Test and mutation results

**`npm run test:all`: exit 0.**

| Step                     | Result                                                                     |
| ------------------------ | -------------------------------------------------------------------------- |
| `test:unit`              | 5 files, 37 tests; coverage 100 % (statements, branches, functions, lines) |
| `test:coverage`          | 35 files, 320 tests; coverage 100 %                                        |
| `test:func` (PostgreSQL) | 14 files, 102 tests                                                        |
| E2E                      | 1 file, 5 tests                                                            |

Format, lint, typecheck, deps and build all passed inside `check`.

**`npm run mutation`: exit 0.**

- Score **94.64 %** (break threshold 80): 104 killed, 2 timeouts, 6 survived, 0 no coverage.
- By file: kernel 100 %, bookings 95.45 %, `shared/retry.ts` 90.63 %.
- After the move it was 94.78 %, with 107 killed.
- The 6 survivors are the same log-message string mutants at the same lines as after the move.
- The 3 fewer killed mutants were on the `[showtime] = await showtimes.getByIds([id])` lookups that `getSlot(id)` replaced.
- No mutant of the new code survived.
- The report in `reports/mutation/` is replaced with this run.

### Commits

1. `e23cac5` docs(adr): 0009 names the lean ShowtimesPort.getSlot
2. `722c60a` docs(architecture): showtimes.getSlot in the cross-module ports
3. `f263a9a` docs(perf): the fix: getSlot, statement counts, threshold and test
4. `41a712e` feat(showtimes): getSlot, one statement on showtime without movie or hall
5. `2628811` perf(bookings): read the showtime slot through the lean getSlot
6. `ec88257` test(pg): statement counts of the seat map, booking and cancel (FR-10)
7. `aad0cc3` feat(perf): threshold on the premiere p95 of POST /bookings (FR-10)
8. `57ab0cc` docs(mutation): the score after the lean showtime lookup
9. `ac159f5` test(mutation): replace the Stryker report with the run after the fix

### Open questions

- **The baseline "Top 3" counts don't match the test's.** In `docs/perf/README.md`, bottleneck 3 says "booking 9 + `BEGIN` / `COMMIT`; cancellation 6 + `BEGIN` / `COMMIT`", which is 11 and 8. The capture before the change measured 10 and 9: booking 8 + `BEGIN` / `COMMIT`, cancellation 7 + `BEGIN` / `COMMIT`, with the user lookup in both. The totals are the same, 19, so one statement may have been counted on the wrong request when the README was written. I didn't change "Top 3", because it describes the baseline. Do you want it corrected?
- **Is the lean port enough?** It removes 2 of the 3 showtime-lookup statements from each request. That should shorten the pool queue, but whether the premiere p95 of `POST /bookings` falls below 332.6 ms is for your after-fix run to show. If it doesn't, the README's next steps are the pool size and the request logging. Moving the showtime lookup in `book` and `cancel` out of the transaction, so it doesn't hold a connection, would be another option.
- **`book` and `cancel` read the slot inside the transaction.** I kept the order of checks in `docs/api.md` and ADR-0004. The slot read is now one statement, so it holds the transaction's connection for less time, but it still holds it.

## Follow-up

### Prompt

> Two things before I push:
>
> 1. The `npm run perf:load -- --quick` run: did it finish, did the threshold check run, and what did it print (met / not met, exit code)? Quick numbers are not comparable, so a "not met" there is fine; I only need to know the check runs and that nothing was written to docs/perf/.
> 2. Yes, correct "Top 3" bottleneck 3 in docs/perf/README.md, in its own commit: "seat map 5; booking 8 + `BEGIN` / `COMMIT`; cancellation 7 + `BEGIN` / `COMMIT`", with a short note that the counts were corrected from the statement capture of test/pg/query-counts.pg.test.ts on the code before the fix (first written as 9 and 6). Commit: docs(perf): correct the baseline statement counts of booking and cancel
>
> Append both answers to your report.

### Answer

**1. The quick load run** finished, all three repeats and all three premiere runs, with no broken run. The threshold check ran:

- the report's "Threshold (FR-10)" section reads: "`POST /bookings` (all responses) in the premiere runs: median p95 816.0 must be below 369.6 - 37.0 = 332.6 ms: not met.";
- `perf:load` printed: "perf:load: the threshold on POST /bookings (all responses) in the premiere runs is not met (816.0 >= 332.6 ms)";
- exit code **1**, which is what FR-3 asks for when the threshold isn't met.

The run wrote only to its run folder, `perf/out/load-2026-12-04T15-53-36-954Z/`, because no `--out` was given; `perf/out/` is git-ignored. `git status` showed nothing changed in `docs/perf/` after the run. The 816.0 ms is a quick-run number (5 s of warm-up, 15 s of measurement, a dirty tree), not comparable with the baseline.

**2. The "Top 3" correction:**

- **The row:** the row for bottleneck 3 in `docs/perf/README.md` now reads "seat map 5; booking 8 + `BEGIN` / `COMMIT`; cancellation 7 + `BEGIN` / `COMMIT`".
- **The note:** a short note under the table says the booking and cancellation counts were corrected from the statement capture of `test/pg/query-counts.pg.test.ts` on the code before the fix, with the user lookup included, and that they were first written as 9 and 6.
- **What stayed:** nothing else in the section changed, and neither did the audit section.

Commit: `18ad21c` docs(perf): correct the baseline statement counts of booking and cancel. This settles the first of the open questions above.
