// Spec 05 AC-1: the perf data generator (scripts/perf/generate.mjs) gives
// the counts of "Load model / Data", and two runs give the same data
// apart from dates. Each run fills its own temporary database with all
// three kinds of migrations applied, like the template.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requestHash } from '../../packages/bookings/src/domain/booking.js';
import { runAllMigrations } from '../../src/shared/db/migrations/index.js';
import {
  dataStats,
  fillDatabase,
  SIZES,
} from '../../scripts/perf/generate.mjs';
import { silent } from '../support/db.js';
import { createTempDatabase, type TempDatabase } from '../support/temp-db.js';

const FIRST_NOW = new Date('2026-12-03T10:17:00Z');
const SECOND_NOW = new Date('2027-02-14T21:45:30Z');

interface Run {
  db: TempDatabase;
  stats: Awaited<ReturnType<typeof dataStats>>;
  premieres: string[];
}

async function generate(now: Date): Promise<Run> {
  const db = await createTempDatabase();
  await runAllMigrations({
    url: db.url,
    log: silent,
    schemaLimitMs: 60_000,
    batchSize: 500,
  });
  const client = new pg.Client({ connectionString: db.url });
  await client.connect();
  try {
    const { premieres } = await fillDatabase(client, now);
    return { db, stats: await dataStats(client, now), premieres };
  } finally {
    await client.end();
  }
}

async function rows<T extends pg.QueryResultRow>(
  url: string,
  text: string,
  values: unknown[] = [],
): Promise<T[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return (await client.query<T>(text, values)).rows;
  } finally {
    await client.end();
  }
}

describe('perf data generator', { timeout: 240_000 }, () => {
  let first: Run;
  let second: Run;

  beforeAll(async () => {
    [first, second] = await Promise.all([
      generate(FIRST_NOW),
      generate(SECOND_NOW),
    ]);
  }, 240_000);

  afterAll(async () => {
    await Promise.all([first.db.drop(), second.db.drop()]);
  });

  it('has the counts of "Data"', () => {
    const { counts, split } = first.stats;
    expect(counts).toMatchObject({
      cinema_hall: 10,
      seat: 1_500,
      movie: 40,
      users: 20_000,
      booking: 100_000,
      idempotency_key: 100_000,
      // 3 000 regular showtimes and 5 premieres.
      showtime: 3_005,
    });
    expect(split).toMatchObject({
      pastShowtimes: 1_500,
      futureShowtimes: 1_505,
      pastBookings: 50_000,
      futureBookings: 50_000,
    });
    expect(split.cancelled / 100_000).toBeCloseTo(0.15, 2);
    expect(first.stats.heavyUsersBookingShare).toBeCloseTo(0.5, 2);
  });

  it('takes 1–4 seats per booking, about 2 on average, and about 39 % of the seats', () => {
    const { seatsPerBooking, occupancy } = first.stats;
    expect(seatsPerBooking.distribution.map((d) => d.seats)).toEqual([
      1, 2, 3, 4,
    ]);
    const reserved = seatsPerBooking.distribution.reduce(
      (sum, d) => sum + d.bookings,
      0,
    );
    const shares = seatsPerBooking.distribution.map(
      (d) => d.bookings / reserved,
    );
    [0.3, 0.45, 0.15, 0.1].forEach((share, i) => {
      expect(shares[i]).toBeCloseTo(share, 1);
    });
    expect(seatsPerBooking.average).toBeCloseTo(2.05, 1);
    expect(occupancy.overall).toBeCloseTo(0.39, 2);
    expect(occupancy.maxPerShowtime).toBeLessThanOrEqual(SIZES.maxOccupancy);
  });

  it('leaves the 5 premieres future and without bookings', async () => {
    const found = await rows<{ id: string; bookings: number }>(
      first.db.url,
      `SELECT s.id, (SELECT count(*) FROM booking b WHERE b.showtime_id = s.id)::int AS bookings
         FROM showtime s WHERE s.id = ANY($1::uuid[]) AND s.starts_at > $2`,
      [first.premieres, FIRST_NOW],
    );
    expect(found).toHaveLength(SIZES.premieres);
    expect(found.every((p) => p.bookings === 0)).toBe(true);
  });

  it('dates bookings before their showtime, and cancellations in between', async () => {
    const [bad] = await rows<{ n: number }>(
      first.db.url,
      `SELECT count(*)::int AS n FROM booking b JOIN showtime s ON s.id = b.showtime_id
        WHERE b.created_at >= s.starts_at OR b.created_at > $1
           OR (b.status = 'CANCELLED') <> (b.cancelled_at IS NOT NULL)
           OR b.cancelled_at < b.created_at OR b.cancelled_at > s.starts_at
           OR b.cancelled_at > $1`,
      [FIRST_NOW],
    );
    expect(bad?.n).toBe(0);
  });

  it("stores the app's request hash for every idempotency key", async () => {
    const sample = await rows<{
      showtime_id: string;
      request_hash: string;
      seat_ids: string[];
    }>(
      first.db.url,
      `SELECT b.showtime_id, k.request_hash,
              array_agg(bs.seat_id::text) AS seat_ids
         FROM idempotency_key k
         JOIN booking b ON b.id = k.booking_id
         JOIN booking_seat bs ON bs.booking_id = b.id
        GROUP BY b.id, b.showtime_id, k.request_hash
        ORDER BY b.id LIMIT 200`,
    );
    expect(sample).toHaveLength(200);
    for (const row of sample) {
      expect(row.request_hash).toBe(requestHash(row.showtime_id, row.seat_ids));
    }
  });

  it('gives the same data apart from dates for another "now"', () => {
    expect(second.stats.counts).toEqual(first.stats.counts);
    expect(second.stats.seatsPerBooking).toEqual(first.stats.seatsPerBooking);
    expect(second.stats.tableChecksums).toEqual(first.stats.tableChecksums);
    expect(second.stats.checksum).toBe(first.stats.checksum);
  });
});
