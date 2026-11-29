// Spec 04, Design "PR 2", AC-5, AC-9 (NFR-3, NFR-4): the demo migrations
// of Lab 4 on a fresh temporary database. The schema migration only adds
// the nullable column booking.cancelled_at, so it applies to a database
// migrated by the previous release with bookings in it, and that release's
// writes still work on the migrated table. The index migration builds
// booking(showtime_id) concurrently, and the index is valid.
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  runAllMigrations,
  runSchemaMigrations,
} from '../../src/shared/db/migrations/index.js';
import { silent } from '../support/db.js';
import {
  createTempDatabase,
  query,
  type TempDatabase,
} from '../support/temp-db.js';

const SCHEMA = fileURLToPath(
  new URL('../../migrations/schema', import.meta.url),
);
/** The first schema migration of this release. */
const ADD_CANCELLED_AT = '0002_booking_cancelled_at';

interface Journal {
  entries: { tag: string }[];
}

/**
 * migrations/schema/ as the previous release shipped it: the journal and
 * the SQL files before this release's first migration.
 */
function previousReleaseFolder(): string {
  const journal = JSON.parse(
    readFileSync(join(SCHEMA, 'meta', '_journal.json'), 'utf8'),
  ) as Journal;
  const cut = journal.entries.findIndex((e) => e.tag === ADD_CANCELLED_AT);
  expect(cut).toBeGreaterThan(0);
  const entries = journal.entries.slice(0, cut);

  const folder = mkdtempSync(join(tmpdir(), 'cinema-schema-prev-'));
  mkdirSync(join(folder, 'meta'));
  writeFileSync(
    join(folder, 'meta', '_journal.json'),
    JSON.stringify({ ...journal, entries }),
  );
  for (const { tag } of entries) {
    copyFileSync(join(SCHEMA, `${tag}.sql`), join(folder, `${tag}.sql`));
  }
  return folder;
}

const ID = {
  user: '00000000-0000-4000-8000-000000000001',
  movie: '00000000-0000-4000-8000-000000000002',
  hall: '00000000-0000-4000-8000-000000000003',
  showtime: '00000000-0000-4000-8000-000000000004',
  reserved: '00000000-0000-4000-8000-000000000005',
  cancelled: '00000000-0000-4000-8000-000000000006',
  afterMigration: '00000000-0000-4000-8000-000000000007',
};

/** An insert of the previous release: it doesn't know cancelled_at. */
const insertBooking = (id: string, status: string, createdAt: string) =>
  `INSERT INTO booking (id, user_id, showtime_id, status, created_at)
   VALUES ('${id}', '${ID.user}', '${ID.showtime}', '${status}', '${createdAt}')`;

let db: TempDatabase;
let previous: string;

beforeEach(async () => {
  db = await createTempDatabase();
  previous = previousReleaseFolder();
});

afterEach(async () => {
  rmSync(previous, { recursive: true, force: true });
  await db.drop();
});

interface BookingRow {
  id: string;
  status: string;
  created_at: Date;
}

/** Columns of the previous release, so it also reads before the migration. */
const BOOKING_COLUMNS = 'id, status, created_at';

const bookings = () =>
  query<BookingRow & { cancelled_at: Date | null }>(
    db.url,
    `SELECT ${BOOKING_COLUMNS}, cancelled_at FROM booking ORDER BY id`,
  );

describe('PR 2: the schema migration on a database of the previous release', () => {
  it('adds a nullable cancelled_at to existing bookings and the previous release keeps writing', async () => {
    expect(
      await runSchemaMigrations({
        url: db.url,
        log: silent,
        limitMs: 20_000,
        folder: previous,
      }),
    ).toEqual({ applied: 2 });
    await query(
      db.url,
      `INSERT INTO users (id, name, email) VALUES ('${ID.user}', 'Alice', 'alice@example.com');
       INSERT INTO movie (id, title, duration_min, age_limit, release_year, description)
         VALUES ('${ID.movie}', 'Orbit', 120, 12, 2026, 'Fixture');
       INSERT INTO cinema_hall (id, hall_number) VALUES ('${ID.hall}', 1);
       INSERT INTO showtime (id, movie_id, hall_id, starts_at)
         VALUES ('${ID.showtime}', '${ID.movie}', '${ID.hall}', '2026-06-02T18:00:00Z');
       ${insertBooking(ID.reserved, 'RESERVED', '2026-06-01T10:00:00Z')};
       ${insertBooking(ID.cancelled, 'CANCELLED', '2026-06-01T11:00:00Z')}`,
    );
    const before = await query<BookingRow>(
      db.url,
      `SELECT ${BOOKING_COLUMNS} FROM booking ORDER BY id`,
    );

    expect(
      await runSchemaMigrations({ url: db.url, log: silent, limitMs: 20_000 }),
    ).toEqual({ applied: 1 });

    // Existing rows are untouched; the column is empty until a cancel or
    // the data migration of PR 3 writes it.
    expect(await bookings()).toEqual(
      before.map((b) => ({ ...b, cancelled_at: null })),
    );
    expect(
      await query(
        db.url,
        `SELECT data_type, is_nullable, column_default FROM information_schema.columns
          WHERE table_name = 'booking' AND column_name = 'cancelled_at'`,
      ),
    ).toEqual([
      {
        data_type: 'timestamp with time zone',
        is_nullable: 'YES',
        column_default: null,
      },
    ]);

    // The previous release still serves during the deploy: its insert and
    // its cancel don't name the new column and still work.
    await query(
      db.url,
      `${insertBooking(ID.afterMigration, 'RESERVED', '2026-06-01T12:00:00Z')};
       UPDATE booking SET status = 'CANCELLED' WHERE id = '${ID.reserved}'`,
    );
    expect(
      (await bookings()).map((b) => [b.id, b.status, b.cancelled_at]),
    ).toEqual([
      [ID.reserved, 'CANCELLED', null],
      [ID.cancelled, 'CANCELLED', null],
      [ID.afterMigration, 'RESERVED', null],
    ]);
  });
});

describe('PR 2: the index migration', () => {
  it('after all migrations booking_showtime_id_idx exists on booking (showtime_id) and is valid', async () => {
    const result = await runAllMigrations({
      url: db.url,
      log: silent,
      schemaLimitMs: 20_000,
      batchSize: 500,
    });

    expect(result.indexes).toEqual({
      skipped: false,
      applied: [
        {
          name: '0000_booking_showtime_id_idx',
          index: 'booking_showtime_id_idx',
          action: 'created',
        },
      ],
    });
    expect(
      await query(
        db.url,
        `SELECT i.indrelid::regclass::text AS "table", i.indisvalid AS valid,
                i.indisready AS ready, pg_get_indexdef(i.indexrelid) AS definition
           FROM pg_index i
          WHERE i.indexrelid = 'booking_showtime_id_idx'::regclass`,
      ),
    ).toEqual([
      {
        table: 'booking',
        valid: true,
        ready: true,
        definition:
          'CREATE INDEX booking_showtime_id_idx ON public.booking USING btree (showtime_id)',
      },
    ]);
  });
});
