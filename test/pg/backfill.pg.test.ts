// Spec 04, Design "PR 3", AC-5: the data migration sets
// cancelled_at = created_at for bookings cancelled before PR 2, in
// batches, on a fresh temporary database with the real migrations/data/.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  runDataMigrations,
  runSchemaMigrations,
} from '../../src/shared/db/migrations/index.js';
import { silent } from '../support/db.js';
import {
  createTempDatabase,
  query,
  type TempDatabase,
} from '../support/temp-db.js';

const BACKFILL = '0000_backfill_booking_cancelled_at';

const USER = '00000000-0000-4000-8000-000000000001';
const MOVIE = '00000000-0000-4000-8000-000000000002';
const HALL = '00000000-0000-4000-8000-000000000003';
const SHOWTIME = '00000000-0000-4000-8000-000000000004';
const booking = (n: number) =>
  `00000000-0000-4000-8000-1000000000${String(n).padStart(2, '0')}`;
const createdAt = (n: number) =>
  new Date(Date.UTC(2026, 5, 1, 10, n)).toISOString();

/** Cancelled before PR 2: no cancelled_at. */
const OLD_CANCELLED = [1, 2, 3, 4, 5];
/** Cancelled after PR 2: its own cancelled_at, which must stay. */
const OWN = 6;
const OWN_CANCELLED_AT = '2026-06-01T15:00:00.000Z';
/** Not cancelled: stays null. */
const RESERVED = 7;

let db: TempDatabase;

beforeEach(async () => {
  db = await createTempDatabase();
  await runSchemaMigrations({ url: db.url, log: silent, limitMs: 20_000 });
  const values = [
    ...OLD_CANCELLED.map(
      (n) => `('${booking(n)}', 'CANCELLED', '${createdAt(n)}', NULL)`,
    ),
    `('${booking(OWN)}', 'CANCELLED', '${createdAt(OWN)}', '${OWN_CANCELLED_AT}')`,
    `('${booking(RESERVED)}', 'RESERVED', '${createdAt(RESERVED)}', NULL)`,
  ];
  await query(
    db.url,
    `INSERT INTO users (id, name, email) VALUES ('${USER}', 'Alice', 'alice@example.com');
     INSERT INTO movie (id, title, duration_min, age_limit, release_year, description)
       VALUES ('${MOVIE}', 'Orbit', 120, 12, 2026, 'Fixture');
     INSERT INTO cinema_hall (id, hall_number) VALUES ('${HALL}', 1);
     INSERT INTO showtime (id, movie_id, hall_id, starts_at)
       VALUES ('${SHOWTIME}', '${MOVIE}', '${HALL}', '2026-06-02T18:00:00Z');
     INSERT INTO booking (id, user_id, showtime_id, status, created_at, cancelled_at)
       SELECT v.id::uuid, '${USER}', '${SHOWTIME}', v.status::booking_status,
              v.created_at::timestamptz, v.cancelled_at::timestamptz
         FROM (VALUES ${values.join(', ')}) AS v(id, status, created_at, cancelled_at)`,
  );
});

afterEach(async () => {
  await db.drop();
});

const cancelledAtById = async () =>
  new Map(
    (
      await query<{ id: string; cancelled_at: Date | null }>(
        db.url,
        'SELECT id, cancelled_at FROM booking',
      )
    ).map((r) => [r.id, r.cancelled_at?.toISOString() ?? null]),
  );

const run = () => runDataMigrations({ url: db.url, log: silent, batchSize: 2 });

describe('PR 3: the cancelled_at backfill', () => {
  it('batch size 2 changes the 5 old cancelled bookings in 3 batches, keeps the others, and a rerun applies nothing', async () => {
    expect(await run()).toEqual({
      skipped: false,
      applied: [{ name: BACKFILL, batches: [2, 2, 1, 0] }],
    });

    const after = await cancelledAtById();
    for (const n of OLD_CANCELLED) {
      expect(after.get(booking(n))).toBe(createdAt(n));
    }
    expect(after.get(booking(OWN))).toBe(OWN_CANCELLED_AT);
    expect(after.get(booking(RESERVED))).toBeNull();

    expect(await run()).toEqual({ skipped: false, applied: [] });
    expect(await cancelledAtById()).toEqual(after);
    expect(
      await query(db.url, 'SELECT name FROM drizzle.data_migrations'),
    ).toEqual([{ name: BACKFILL }]);
  });
});
