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
- Each kind is recorded in its own journal; a PostgreSQL advisory lock lets only one instance migrate at a time.
- Schema migrations are backward compatible with the previous release: add first (expand), remove in a later release (contract).
- Seed is a separate command, never part of any migration.
- Pros: startup time stays short; long work doesn't cause restarts; the old version keeps working; same mechanism everywhere.
- Cons: three journals and a background runner to maintain; data and indexes may still be in progress while the new version already serves traffic, so code must not depend on them being done; expand/contract means some changes take two releases.

## Decision

Option D.

- `/ready` returns `200` only after the database is reachable and schema migrations are applied (spec FR-5); data and index migrations don't affect it.
- Background failures are logged and retried on the next start; they don't stop the server.
- Demo migrations for Lab 4: an index on `booking(showtime_id)` (a foreign key without its own index) and a data migration that lower-cases user emails.

## Consequences

- Good: a deploy can't loop on a slow migration; the old version stays correct during the switch.
- Good: the same image migrates staging and prod the same way, so a schema migration that succeeded on staging is expected to succeed on prod.
- Good: two instances starting together don't race.
- Bad: code must work both with and without the newest index and data migration applied.
- Bad: drops and renames need two releases (expand, then contract).
- Bad: Drizzle's migrator handles one folder at a time and runs each migration in a transaction; index migrations need their own runner outside a transaction.
