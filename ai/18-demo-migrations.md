# 18 — Demo migrations (Lab 4, PR 2)

## Prompt

> Implement PR 2 of spec 04 (specs/04-cicd.md, Design: "PR 2"), on the current branch lab4-demo-migrations. Read first: specs/04-cicd.md, adr/0007-zero-downtime-migrations.md, docs/architecture.md (Migrations, Data), standards/definition-of-done.md (Migrations). The docs are the source of requirements; don't change them. If something is unclear or contradicts the code, stop and ask.
>
> Scope:
>
> 1. Schema migration: add the nullable column booking.cancelled_at (timestamptz, no default) to the Drizzle schema and generate the migration with drizzle-kit into migrations/schema/. The generated SQL must be only ALTER TABLE ... ADD COLUMN, nothing else (expand, NFR-3). Existing migrations and their journal stay unchanged.
> 2. Cancelling a booking writes cancelled_at = the time from Clock, in both the PostgreSQL and the in-memory implementations. cancelled_at is not part of the API: no DTO or response changes.
> 3. Index migration: migrations/indexes/0000_booking_showtime_id_idx.sql with one statement, CREATE INDEX CONCURRENTLY booking_showtime_id_idx ON booking (showtime_id); not declared in the Drizzle schema.
> 4. No data migration in this PR (that is PR 3).
> 5. Tests: cancel sets cancelled_at (PostgreSQL), the API response is unchanged, the schema migration applies on a database migrated by the previous release with existing bookings, and after all migrations booking_showtime_id_idx exists and is valid.
>
> Rules: conventional commits, one logical step per commit, npm run test:all before each commit that touches code; don't push, don't touch staging. At the end, report what you did and anything in the docs you think is wrong.

## Answer

I implemented PR 2 in three commits on `lab4-demo-migrations`. `npm run test:all` passed before each commit, and the last run had 37 + 183 unit/in-memory, 92 PostgreSQL and 5 E2E tests passing. Nothing is pushed and staging wasn't touched.

| Commit                                                                 | What                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `c714770 feat(db): add nullable booking.cancelled_at column`           | Added `cancelledAt` to the Drizzle schema. `drizzle-kit generate` produced `migrations/schema/0002_booking_cancelled_at.sql`, which contains only `ALTER TABLE "booking" ADD COLUMN "cancelled_at" timestamp with time zone;`, plus its snapshot. The journal only gained an entry; existing migrations are unchanged. |
| `d2b6f06 feat(bookings): record the cancellation time in cancelled_at` | Cancelling now writes `cancelled_at` from `Clock` in both the PostgreSQL and in-memory repositories. The service uses a single `clock.now()` for both the "has it started" check and the write. The DTOs are unchanged.                                                                                                |
| `abddaad feat(db): build booking(showtime_id) with an index migration` | Added `migrations/indexes/0000_booking_showtime_id_idx.sql` with the one `CREATE INDEX CONCURRENTLY` statement. It isn't in the Drizzle schema, and `drizzle-kit generate` afterwards reports no schema changes.                                                                                                       |

**Tests added:**

- **`test/pg/cancelled-at.pg.test.ts`:**
  - A new booking has `cancelled_at` null, and cancelling sets it to the Clock time.
  - Cancelling again keeps the first time.
  - The cancel response and `GET /me/bookings` have exactly the same fields as before.
- **`test/pg/demo-migrations.pg.test.ts`:**
  - **Upgrade:** a temporary database is migrated with the previous release's journal (0000–0001) and given bookings, some reserved and some cancelled. Applying the new migration applies 1, leaves the rows unchanged with `cancelled_at` null, and the column is nullable with no default. An insert and a cancel written the old way, without the new column, still work.
  - **Index:** after all migrations on a fresh database, `booking_showtime_id_idx` is reported as `created`, sits on `booking (showtime_id)`, and is valid and ready.
- **In-memory repository unit test:** cancel sets `cancelledAt` and stores its own copy of the date.

**Small changes outside the listed scope:**

- The internal `BookingRecord` type gained `cancelledAt: Date | null`. It is never put into a DTO.
- I removed `migrations/indexes/.gitkeep`, since the folder now has a real file.

**Limits of the checks:** the "previous release keeps working" test runs the old release's writes as plain SQL, not the old application code. The full check is still AC-9 on staging: `curl` in a loop during the deploy.

**Docs:** I found nothing that contradicts the code or this task. The column, the index and the Migrations rules in `docs/architecture.md` already match. Two lines are slightly out of date, and I left them as they are:

- `docs/architecture.md:90` says the Labs 2–3 migrations "move to `migrations/schema/`", but that move has already happened.
- The comment in `drizzle.config.ts` says migrations are applied by `npm run db:migrate`. Since Lab 4 the image also runs them on start. This is a code comment, not a doc.
