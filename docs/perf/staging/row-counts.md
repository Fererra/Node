# Staging row counts before and after the control run

Spec 05 AC-5, NFR-5. Read-only `SELECT count(*)` queries on the staging database (Render Postgres `cinema-staging-db`), run outside CI. Times are UTC, 2026-12-04.

| Table             | Before (12:04:21) | After (12:09:37) |
| ----------------- | ----------------- | ---------------- |
| `booking`         | 4                 | 4                |
| `booking_seat`    | 0                 | 0                |
| `idempotency_key` | 4                 | 4                |
| `users`           | 2                 | 2                |
| `movie`           | 4                 | 4                |
| `showtime`        | 6                 | 6                |
| `seat`            | 18                | 18               |

Latest booking `created_at`: 2026-11-30 16:46:03.528 both times; latest `cancelled_at`: 2026-11-30 16:46:14.470 both times.

The staging app log between 12:07 and 12:09:36 has no `POST`, `PUT`, `DELETE` or `PATCH` request: the run sent only `GET`s.
