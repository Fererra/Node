# Staging row counts before and after the control run

Spec 05 AC-5, NFR-5. Read-only `SELECT count(*)` queries on the staging database (Render Postgres `cinema-staging-db`), run outside CI. Times are UTC, 2026-12-04.

Before this run the staging seed was reloaded from my machine (`npm run db:seed -- --yes`, FR-6), because the showtimes of the old seed were all in the past and the run would have skipped the seat map. The reload is a separate step, not part of the run.

| Table               | Before (12:53:43) | After (12:57:54) |
| ------------------- | ----------------- | ---------------- |
| `booking`           | 0                 | 0                |
| `booking_seat`      | 0                 | 0                |
| `idempotency_key`   | 0                 | 0                |
| `users`             | 2                 | 2                |
| `movie`             | 4                 | 4                |
| `showtime` (future) | 6 (4)             | 6 (4)            |
| `seat`              | 18                | 18               |

The staging app log between 12:53:44 and 12:57:51 has no `POST`, `PUT`, `DELETE` or `PATCH` request: the run sent only `GET`s, including `GET /showtimes/:id/seats`.

An earlier run at 12:07 (before the reload) also left the data unchanged, but it had no seat map requests, so it was replaced by this one.
