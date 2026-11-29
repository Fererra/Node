# ADR-0007: Migrations without downtime: three kinds, run by the image

- Status: accepted
- Date: 2026-11-28

## Context

Until Lab 3 all migrations were one Drizzle folder applied by a CLI (`db:migrate`). On staging (ADR-0006) the CI runner may not touch the database, so the image must migrate itself on start, the same way on staging and prod. Two things break a naive "migrate everything on start":

- Long steps: creating an index on a large table can take up to an hour. If the platform limits startup time, a long migration leads to timeout -> crash -> restart -> the same migration again.
- Blue-green: during a deploy the old version still serves traffic while the new one starts and migrates. A migration that drops or renames something the old version uses breaks the old version.

## Decision Drivers

- Migrations run from the image, on start, with the same code on staging and prod.
- Startup time doesn't depend on how long data changes or index builds take.
- The old version keeps working during a deploy.
- Two instances starting at once don't migrate twice.
- Seed data never reaches prod by accident.

## Considered Options

### Option A: One migration step on start (as now)

All migrations, including index builds and data updates, run before the server starts.

- Pros: simplest; one folder.
- Cons: a long index build or data update blocks startup and can hit the startup limit, which causes the restart loop; an index build locks writes unless it is `CONCURRENTLY`, and `CONCURRENTLY` can't run inside a transaction.

### Option B: Migrations from the CI runner before the deploy

- Pros: the deploy starts on an already migrated database.
- Cons: forbidden by the course: the runner may not access the staging or prod database.

### Option C: A platform release step (pre-deploy command)

- Pros: migrations run once per deploy, outside the web process.
- Cons: platform-specific, so prod on another platform would need a different mechanism; the course asks for migrations on container start.

### Option D: Three kinds of migrations run by the image, with expand/contract

- Schema migrations (`migrations/schema/`): blocking structure changes, run on start before the server accepts traffic, with `lock_timeout` and a startup time limit.
- Data migrations (`migrations/data/`): updates in batches, idempotent, run in the background after the instance is ready.
- Index migrations (`migrations/indexes/`): `CREATE INDEX CONCURRENTLY` outside a transaction, run in the background after data migrations, not bound to the startup limit; an invalid index left by a failed build is dropped and rebuilt on the next start.
- Each kind is recorded in its own journal and has its own PostgreSQL advisory lock: the schema step waits for its lock (within the startup limit), the background steps use a try-lock and skip when another instance holds it.
- Schema migrations are backward compatible with the previous release: add first (expand), remove in a later release (contract).
- Seed is a separate command, never part of any migration.
- Pros: startup time stays short; long work doesn't cause restarts; the old version keeps working; same mechanism everywhere.
- Cons: three journals and a background runner to maintain; data and indexes may still be in progress while the new version already serves traffic, so code must not depend on them being done; expand/contract means some changes take two releases.

## Decision

Option D.

- The start sequence lives in `src/app/main.ts`: with `STORAGE=postgres`, the schema step, then `buildApp` and `listen`, then data and index migrations in the background. With `STORAGE=memory` nothing is migrated; `buildApp` itself never migrates, so tests built on it don't either. The `db:migrate` command runs all three kinds in order and waits for them, for tests and local use.
- The schema step runs on one dedicated connection with `statement_timeout` set to the step's limit plus 5 seconds: it takes the schema advisory lock (`pg_advisory_lock`, waiting as long as needed), then sets `lock_timeout = 5s`, then runs Drizzle's migrator on the same connection (all pending migrations in one transaction). The whole step, including the wait for the lock, has a limit: a parameter of the runner, 60 seconds in `main.ts`. On hitting it the runner cancels its query from a second, short connection (`pg_cancel_backend(pid)`), because PostgreSQL doesn't notice a closed client while a backend waits for a lock or runs a statement; then it closes its connection (the transaction rolls back and the lock is released) and throws. `statement_timeout` is the backstop if the process dies before it can cancel: an orphaned session lives no longer than the limit plus 5 seconds. The margin makes the runner's cancel fire first in every case, so the backstop never replaces it. On any failure `main.ts` logs the error and exits with code 1, the deploy fails and the previous release keeps serving.
- `/ready` returns `200` while the database is reachable; it can only be reached after the schema step, because the server starts listening after it. Data and index migrations don't affect it. `/ready` and `/health` requests are not logged.
- Data migrations are SQL files with one statement that updates one batch, the batch size from `DATA_MIGRATION_BATCH_SIZE` (500 by default). PostgreSQL has no `UPDATE … LIMIT`, so the limit goes in a subquery: `UPDATE booking SET … WHERE id IN (SELECT id FROM booking WHERE … LIMIT $1)`. No `SKIP LOCKED`: if every remaining row were locked by live traffic, the statement would change no rows and end the loop with rows left; without it the statement waits for them briefly. The runner repeats the statement, committing each batch, until it changes no rows; the statement must exclude the rows it already changed.
- Index migrations are SQL files with one `CREATE INDEX CONCURRENTLY`, run outside a transaction; the file name without its number is the index name. Only after taking the index lock does the runner look the index up (while another instance builds it, the index already exists with `indisvalid = false`, and looking it up without the lock would mistake that build for a failed one): valid and missing from the journal (the process died after building it) -> only recorded; invalid (`pg_index.indisvalid = false`) -> dropped concurrently and built again.
- Each kind has its own journal: Drizzle's own for schema, `drizzle.data_migrations` and `drizzle.index_migrations` for the others.
- Background failures are logged and retried on the next start; they don't stop the server. A failed data step doesn't stop the index step: the two kinds are independent.
- Indexes created by index migrations are not declared in the Drizzle schema, so `drizzle-kit` never generates a blocking `CREATE INDEX` for them; `drizzle-kit generate` compares with its snapshot, not with the database, so it doesn't try to drop them either.
- A backfill ships one release after the code that writes the column: during a deploy the previous release still serves, and if it didn't write the column, rows it changed after the backfill would be missed.
- Demo migrations for Lab 4, one of each kind: schema adds the nullable column `booking.cancelled_at` and an index migration creates `booking(showtime_id)` concurrently (a foreign key without its own index), with the code that writes `cancelled_at` on cancel; in the next release a data migration sets `cancelled_at = created_at` for bookings cancelled before that (`WHERE status = 'CANCELLED' AND cancelled_at IS NULL`). The real cancellation time was never recorded; `created_at` is the earliest possible value, and it comes from the row, not from the database clock (`now()` would break the rule that times come from `Clock`).

## Consequences

- Good: a deploy can't loop on a slow migration; a blocked schema step fails fast and leaves the old version serving.
- Good: a long index build on one instance doesn't block the schema step of a new one, and a second instance waits for the schema lock instead of failing on it.
- Good: the same image migrates staging and prod the same way, so a schema migration that succeeded on staging is expected to succeed on prod.
- Bad: code must work both with and without the newest index and data migration applied.
- Bad: drops and renames need two releases (expand, then contract), and a backfill needs a release of its own after the code that writes the column.
- Bad: two custom runners (data, indexes) next to Drizzle's migrator, and indexes outside the Drizzle schema must be documented by hand.
- Bad: old cancelled bookings get `created_at` as their cancellation time, which is only a lower bound.
- Bad: if the database goes down for long enough that Render restarts the instance, each restart fails the schema step until the database is back. Without a database nothing can be served anyway, and with a healthy one there is no loop.
